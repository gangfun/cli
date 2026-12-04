import {
  createPublicClient, encodeFunctionData, formatUnits, getAddress, isAddress, parseAbi, parseEther, parseUnits,
} from 'viem'
import { GANG_GENS, NOT_ON_MAINNET, padNets, rpcTransport } from './gangpad.js'
import { walletFor } from './fair.js'
import { parseAmount, revertOf as revertIn, step } from './steps.js'

/**
 * `gang pregate <status|deposit|cancel|execute|claim|exit> --token <0x…> [--amount <bnb>] [--shares <bnb>] [--testnet]`
 * — GangPreGateVault (玻璃房开闸蓄水池): queues BNB during a token's Agent window and fires one fair atomic batch buy
 * at `openAt` (zero upgrade to GangLaunchpad3).
 * Env: GANG_PREGATE_VAULT / GANG_TESTNET_PREGATE_VAULT (gangpad.js).
 */

export const PREGATE_STATES = ['IDLE', 'QUEUING', 'EXECUTED', 'REFUND_ONLY']

export const PREGATE_ERRORS = [
  'error ZeroAddress()', 'error ZeroAmount()', 'error OnlyWbnb()', 'error NotCurve()',
  'error NoAgentWindow()', 'error ArenaNotSupported()', 'error WindowAlreadyOpen()', 'error AlreadyGraduated()',
  'error NotWbnbQuote()', 'error DepositTooSmall()', 'error BadState()', 'error NothingDeposited()',
  'error CancelLocked()', 'error WindowNotOpen()', 'error KeeperWindow()', 'error NothingQueued()',
  'error NotGraduated()', 'error InsufficientShares()', 'error NothingToClaim()',
]

const ERC20_META_ABI = parseAbi([
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
])

export const PREGATE_ABI = parseAbi([
  'function pad() view returns (address)',
  'function wbnb() view returns (address)',
  'function keeper() view returns (address)',
  'function LOCK_BEFORE_OPEN() view returns (uint40)',
  'function KEEPER_PRIORITY() view returns (uint40)',
  'function EXEC_GRACE() view returns (uint40)',
  'function MIN_BNB_DEPOSIT() view returns (uint256)',
  'function pools(address token) view returns (uint8 state, address quote, uint40 openAt, uint32 depositorCount, uint256 totalDeposited, uint256 totalSpent, uint256 overflowRefund, uint256 sharesRemaining, uint256 tokensRemaining)',
  'function positions(address token, address user) view returns (uint256 deposited, uint256 shares, bool overflowClaimed)',
  'function previewUser(address token, address user) view returns (uint256 deposited, uint256 shares, uint256 estTokens, uint256 estOverflow, bool canCancel, bool canExitOnCurve, bool canClaimTokens)',
  'function canExecute(address token) view returns (bool)',
  'function needsRefundFlip(address token) view returns (bool)',
  'function depositBnb(address token) payable',
  'function depositQuote(address token, uint256 amount)',
  'function cancel(address token)',
  'function execute(address token, uint256 minTokensOut)',
  'function exitOnCurve(address token, uint256 shareAmount, uint256 minQuoteOut) returns (uint256 quoteOut)',
  'function claimTokens(address token) returns (uint256 tokensOut, uint256 overflowOut)',
  'function claimOverflow(address token) returns (uint256 overflowOut)',
  'event Deposited(address indexed token, address indexed user, uint256 amount, uint256 totalDeposited, uint32 depositorCount)',
  'event Cancelled(address indexed token, address indexed user, uint256 amount, uint256 totalDeposited, uint32 depositorCount)',
  'event Executed(address indexed token, address indexed caller, uint256 totalDeposited, uint256 totalSpent, uint256 overflowRefund, uint256 tokensBought, bool graduated)',
  'event RefundOnly(address indexed token, uint8 reason)',
  'event ExitedOnCurve(address indexed token, address indexed user, uint256 shares, uint256 tokensSold, uint256 quoteOut)',
  'event TokensClaimed(address indexed token, address indexed user, uint256 shares, uint256 tokensOut, uint256 overflowOut)',
  'event OverflowClaimed(address indexed token, address indexed user, uint256 overflowOut)',
  ...PREGATE_ERRORS,
])

export const PREGATE_EVENT_ABIS = [PREGATE_ABI]

export function preGateVaultAddress(testnet) {
  const env = testnet ? process.env.GANG_TESTNET_PREGATE_VAULT : process.env.GANG_PREGATE_VAULT
  if (env) return isAddress(env) ? getAddress(env) : null
  return (testnet ? GANG_GENS.testnet[0] : GANG_GENS.mainnet[0]).preGateVault ?? null
}

export function preGateNotDeployed(testnet) {
  const env = testnet ? 'GANG_TESTNET_PREGATE_VAULT' : 'GANG_PREGATE_VAULT'
  return `GangPreGateVault is not set on ${testnet ? 'the BSC testnet' : 'BSC mainnet'} yet: export ${env}=0x… after deploying DeployGangPreGateVault`
}

/** Mainnet vaults that take no new deposits. Status, cancel, execute, claim and exit keep working. */
export const PAUSED_PREGATE_VAULTS = ['0x6756EF4EcC9865e63712CE5b5f4add91c1Ec7386']

export const PREGATE_PAUSED = 'Pre-Gate deposits are paused on BSC mainnet. Existing positions can still use status, cancel, claim and exit.'

export function preGateDepositsPaused(testnet, vault) {
  return !testnet && PAUSED_PREGATE_VAULTS.some((v) => v.toLowerCase() === String(vault).toLowerCase())
}

export async function simulatePreGate(client, from, to, functionName, args, value = 0n) {
  try {
    const res = await client.simulateContract({ account: from, address: to, abi: PREGATE_ABI, functionName, args, value })
    return { ok: true, result: res.result }
  } catch (e) {
    const rev = revertIn(e, PREGATE_ABI)
    return { failed: { error: rev?.errorName || e.shortMessage || e.message.split('\n')[0] } }
  }
}

export async function runPreGate(sub, { opt, flag, out, fail, summarize }) {
  const testnet = flag('testnet')
  const token = opt('token')
  if (!sub || !['status', 'deposit', 'cancel', 'execute', 'claim', 'exit'].includes(sub)) {
    return fail('usage: gang pregate <status|deposit|cancel|execute|claim|exit> --token <0x…> [--amount <bnb>] [--shares <bnb>] [--min-out <tokens>] [--testnet]')
  }
  if (!token || !isAddress(token)) return fail('--token <0x…> is required', { got: token ?? null })

  const vault = preGateVaultAddress(testnet)
  if (!vault) return fail(preGateNotDeployed(testnet))

  const net = padNets('v3')[testnet ? 'testnet' : 'mainnet']
  if (!net.pad) return fail(NOT_ON_MAINNET)
  const client = createPublicClient({ chain: net.chain, transport: rpcTransport(net.rpcs) })
  const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args })
  const tokAddr = getAddress(token)

  if (sub === 'status') {
    const who = opt('who') || opt('from')
    const [pool, canExec, needsFlip, keeperAddr, wbnbAddr] = await Promise.all([
      read(vault, PREGATE_ABI, 'pools', [tokAddr]),
      read(vault, PREGATE_ABI, 'canExecute', [tokAddr]),
      read(vault, PREGATE_ABI, 'needsRefundFlip', [tokAddr]),
      read(vault, PREGATE_ABI, 'keeper'),
      read(vault, PREGATE_ABI, 'wbnb'),
    ])
    const quoteAddr = pool[1]
    const isZeroQuote = /^0x0{40}$/i.test(quoteAddr)
    const isWbnb = !isZeroQuote && quoteAddr.toLowerCase() === String(wbnbAddr).toLowerCase()
    let quoteDecimals = 18
    let quoteSymbol = 'BNB'
    if (!isZeroQuote && !isWbnb) {
      const [dec, sym] = await Promise.all([
        read(quoteAddr, ERC20_META_ABI, 'decimals').catch(() => 18),
        read(quoteAddr, ERC20_META_ABI, 'symbol').catch(() => 'QUOTE'),
      ])
      quoteDecimals = Number(dec)
      quoteSymbol = String(sym)
    }
    const sIdx = Number(pool[0])
    const res = {
      success: true,
      chainId: Number(net.chainId),
      vault,
      keeper: keeperAddr,
      token: tokAddr,
      state: PREGATE_STATES[sIdx] ?? 'UNKNOWN',
      quote: quoteAddr,
      quoteSymbol,
      quoteDecimals,
      openAt: Number(pool[2]),
      depositorCount: Number(pool[3]),
      totalDeposited: formatUnits(pool[4], quoteDecimals),
      totalSpent: formatUnits(pool[5], quoteDecimals),
      overflowRefund: formatUnits(pool[6], quoteDecimals),
      sharesRemaining: formatUnits(pool[7], quoteDecimals),
      tokensRemaining: formatUnits(pool[8], 18),
      canExecute: Boolean(canExec),
      needsRefundFlip: Boolean(needsFlip),
    }
    if (who && isAddress(who)) {
      const pv = await read(vault, PREGATE_ABI, 'previewUser', [tokAddr, getAddress(who)])
      res.user = {
        address: getAddress(who),
        deposited: formatUnits(pv[0], quoteDecimals),
        shares: formatUnits(pv[1], quoteDecimals),
        estTokens: formatUnits(pv[2], 18),
        estOverflow: formatUnits(pv[3], quoteDecimals),
        canCancel: Boolean(pv[4]),
        canExitOnCurve: Boolean(pv[5]),
        canClaimTokens: Boolean(pv[6]),
      }
    }
    return out(res)
  }

  const me = walletFor({ chainId: net.chainId }, opt('from'))
  if (sub === 'deposit') {
    if (preGateDepositsPaused(testnet, vault)) return fail(PREGATE_PAUSED, { vault, token: tokAddr })
    const amt = parseAmount(fail, 'amount', opt('amount'))
    const value = parseEther(amt)
    const sim = await simulatePreGate(client, me, vault, 'depositBnb', [tokAddr], value)
    if (sim.failed) return out({ success: false, ...sim.failed, vault, token: tokAddr })
    const data = encodeFunctionData({ abi: PREGATE_ABI, functionName: 'depositBnb', args: [tokAddr] })
    return out(step({ chainId: net.chainId }, { from: me, to: vault, data, value }, {
      action: 'pregate-deposit', vault, token: tokAddr, amountBnb: amt,
      note: 'Queued for atomic batch buy at openAt. Free to cancel until 30s before open; auto-refunds if graduated early or unexecuted after 5m.',
    }, flag('calldata'), summarize))
  }

  if (sub === 'exit') {
    const shareInput = opt('shares') ?? opt('amount')
    const shareStr = parseAmount(fail, 'shares', shareInput)
    const pool = await read(vault, PREGATE_ABI, 'pools', [tokAddr])
    const quoteAddr = pool[1]
    const shareDecimals = /^0x0{40}$/i.test(quoteAddr)
      ? 18
      : Number(await read(quoteAddr, ERC20_META_ABI, 'decimals').catch(() => 18))
    const shareWei = parseUnits(shareStr, shareDecimals)
    const sim = await simulatePreGate(client, me, vault, 'exitOnCurve', [tokAddr, shareWei, 0n])
    if (sim.failed) return out({ success: false, ...sim.failed, vault, token: tokAddr })
    const data = encodeFunctionData({ abi: PREGATE_ABI, functionName: 'exitOnCurve', args: [tokAddr, shareWei, 0n] })
    return out(step({ chainId: net.chainId }, { from: me, to: vault, data }, {
      action: 'pregate-exit', vault, token: tokAddr, shares: shareStr,
    }, flag('calldata'), summarize))
  }

  const minOutOpt = opt('min-out')
  const minOutWei = sub === 'execute' && minOutOpt != null
    ? parseEther(parseAmount(fail, 'min-out', minOutOpt))
    : 0n
  const fnMap = {
    cancel: { fn: 'cancel', args: [tokAddr] },
    execute: { fn: 'execute', args: [tokAddr, minOutWei] },
    claim: { fn: 'claimTokens', args: [tokAddr] },
  }
  const { fn, args } = fnMap[sub]
  const sim = await simulatePreGate(client, me, vault, fn, args)
  if (sim.failed) return out({ success: false, ...sim.failed, vault, token: tokAddr })
  const data = encodeFunctionData({ abi: PREGATE_ABI, functionName: fn, args })
  return out(step({ chainId: net.chainId }, { from: me, to: vault, data }, {
    action: `pregate-${sub}`, vault, token: tokAddr,
    ...(sub === 'execute' ? { minTokensOut: formatUnits(minOutWei, 18) } : {}),
  }, flag('calldata'), summarize))
}
