import {
  createPublicClient, encodeFunctionData, formatUnits, getAddress, hexToString, isAddress,
  keccak256, parseAbi, parseEther, toHex, zeroAddress,
} from 'viem'
import { atTokenPad, GANG_GENS, NOT_ON_MAINNET, padNets, rpcTransport } from './gangpad.js'
import { walletFor } from './fair.js'
import { parseAmount, revertOf as revertIn, step } from './steps.js'

/**
 * `gang claim-bounty <status|fund|expire|finalize|bind|split|burn>` and
 * `gang create … --buy-tax <1-5> --sell-tax <1-5> --claim-platform <x|github|square> --claim-target <handle> [--claim-days <3-30>] [--claim-creator-bps <0-2000>] [--claim-payee <addr>]`
 * — GangClaimModule (指名悬赏认领, `claim-burn-v1`).
 * Env: GANG_CLAIM_FACTORY / GANG_TESTNET_CLAIM_FACTORY (gangpad.js).
 */

export const CLAIM_TYPE = 'claim-burn-v1'
export const CLAIM_FLAGS = ['claim-platform', 'claim-target', 'claim-days', 'claim-creator-bps', 'claim-payee']
export const CLAIM_STATE_NAMES = ['PENDING', 'CLAIM_REQUESTED', 'CLAIMED', 'BURNING']

export const CLAIM_PLATFORMS = {
  x: { id: 1, slug: 'x', label: 'X' },
  twitter: { id: 1, slug: 'x', label: 'X' },
  github: { id: 2, slug: 'github', label: 'GitHub' },
  square: { id: 3, slug: 'square', label: 'Binance Square' },
  'binance-square': { id: 3, slug: 'square', label: 'Binance Square' },
}

export const CLAIM_ERRORS = [
  'error ZeroAddress()', 'error ZeroAmount()', 'error NotClone()', 'error NotFactory()',
  'error AlreadyInitialized()', 'error BadQuote()', 'error BadPlatform()', 'error BadTarget()',
  'error BadDuration()', 'error BadBps()', 'error BadPayee()', 'error NotDev()', 'error NotBeneficiary()',
  'error NotGuardian()', 'error AlreadyBound()', 'error NotBound()', 'error WrongToken()', 'error WrongQuote()',
  'error NotCurve()', 'error NotCreator()', 'error NotRecipient()', 'error NotWbnbQuote()', 'error NotFundable()',
  'error BadState()', 'error BadClaimant()', 'error BadProof()', 'error SigExpired()', 'error BadSignature()',
  'error ClaimDeadlinePassed()', 'error ChallengeNotOver()', 'error NotExpired()', 'error NothingOwed()',
  'error NothingToBurn()', 'error BurnTooSoon()', 'error NotTradable()', 'error Slippage()', 'error NotSweepable()',
]

export const CLAIM_FACTORY_ABI = parseAbi([
  'function create(address token, address claimQuote, uint8 platform, bytes32 targetIdHash, uint64 claimDuration, uint16 creatorBps, address payee, bytes32 salt) returns (address module)',
  'function predict(address dev, bytes32 salt) view returns (address)',
  'function pad() view returns (address)',
  'function admin() view returns (address)',
  'function registry() view returns (address)',
  'function vanityEnabled() view returns (bool)',
  'error NotAgent()', 'error WrongHandler()', 'error NoVanityDeployer()', 'error BadToken()',
  'event Created(address indexed dev, address indexed module, address indexed token, address claimQuote, uint8 platform, bytes32 targetIdHash, uint64 claimDuration, uint16 creatorBps, address payee)',
  ...CLAIM_ERRORS,
])

export const CLAIM_ABI = parseAbi([
  'function moduleType() view returns (bytes32)',
  'function pad() view returns (address)',
  'function dev() view returns (address)',
  'function payee() view returns (address)',
  'function claimToken() view returns (address)',
  'function claimQuote() view returns (address)',
  'function platform() view returns (uint8)',
  'function targetIdHash() view returns (bytes32)',
  'function claimDuration() view returns (uint64)',
  'function creatorBps() view returns (uint16)',
  'function token() view returns (address)',
  'function quote() view returns (address)',
  'function boundAt() view returns (uint64)',
  'function gradAt() view returns (uint64)',
  'function claimDeadline() view returns (uint64)',
  'function effectiveDeadline() view returns (uint64)',
  'function canExpire() view returns (bool)',
  'function state() view returns (uint8)',
  'function pendingClaimant() view returns (address)',
  'function claimUnlockAt() view returns (uint64)',
  'function claimNonce() view returns (uint256)',
  'function beneficiary() view returns (address)',
  'function bountyHeld() view returns (uint256)',
  'function buybackLeft() view returns (uint256)',
  'function unsplit() view returns (uint256)',
  'function previewWork() view returns (bool due, uint256 minOut)',
  'function bind(address token)',
  'function fund(uint256 amount)',
  'function fundBnb() payable',
  'function split()',
  'function expire()',
  'function finalizeClaim()',
  'function burnChunk(uint256 minTokensOut) returns (uint256 quoteIn, uint256 burned)',
  'event Bound(address indexed token, address indexed quote, uint64 boundAt)',
  'event GraduationSynced(address indexed pair, uint64 gradAt, uint64 claimDeadline)',
  'event Funded(address indexed from, uint256 amount, uint256 bountyHeld)',
  'event Split(uint256 incoming, uint256 toTargetSide, uint256 toDev, uint8 state)',
  'event DevOwed(uint256 amount)',
  'event DevReleased(uint256 amount)',
  'event BeneficiaryOwed(uint256 amount)',
  'event BeneficiaryReleased(uint256 amount)',
  'event Shortfall(uint256 amount)',
  'event PayeeSet(address indexed oldPayee, address indexed newPayee)',
  'event BeneficiarySet(address indexed oldBeneficiary, address indexed newBeneficiary)',
  'event ClaimRequested(address indexed claimant, bytes32 indexed proofUrlHash, uint64 unlockAt, uint256 nonce)',
  'event ClaimRejected(address indexed claimant, bytes32 indexed proofUrlHash, uint256 newNonce, string reason)',
  'event ClaimFinalized(address indexed beneficiary, bytes32 indexed proofUrlHash, uint256 paidAmount)',
  'event ExpiredToBurn(uint256 amount, bool graduated)',
  'event BoughtBack(uint256 quoteIn, uint256 burned, uint256 left)',
  'event Swept(address indexed asset, uint256 amount)',
  ...CLAIM_ERRORS,
])

export const CLAIM_EVENT_ABIS = [CLAIM_FACTORY_ABI, CLAIM_ABI]

const PAD_TAX_ABI = parseAbi([
  'function taxConfigOf(address token) view returns (uint16 buyTaxBps, uint16 sellTaxBps, uint16 dividendBps, address recipient)',
])
const ERC20_META_ABI = parseAbi([
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
])

export function claimFactoryAddress(testnet) {
  const env = testnet ? process.env.GANG_TESTNET_CLAIM_FACTORY : process.env.GANG_CLAIM_FACTORY
  if (env) return isAddress(env) ? getAddress(env) : null
  return (testnet ? GANG_GENS.testnet[0] : GANG_GENS.mainnet[0]).claimFactory ?? null
}

export function claimNotDeployed(testnet) {
  const env = testnet ? 'GANG_TESTNET_CLAIM_FACTORY' : 'GANG_CLAIM_FACTORY'
  return `GangClaimModuleFactory is not set on ${testnet ? 'the BSC testnet' : 'BSC mainnet'} yet: export ${env}=0x… after deploying DeployGangClaimModuleFactory`
}

export function normalizeClaimTarget(platformInput, rawTarget) {
  const key = String(platformInput ?? '').trim().toLowerCase()
  const plat = CLAIM_PLATFORMS[key]
  if (!plat) return { error: `--claim-platform must be x, github, or square (got "${platformInput ?? ''}")` }
  let s = String(rawTarget ?? '').trim()
  if (plat.id === 1) {
    s = s.replace(/^https?:\/\/(www\.)?(x\.com|twitter\.com)\//i, '').split(/[/?#]/)[0].replace(/^@+/, '').toLowerCase()
    if (!/^[a-z0-9_]{1,15}$/.test(s)) return { error: `--claim-target invalid X handle "${rawTarget}"` }
  } else if (plat.id === 2) {
    s = s.replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '')
    const parts = s.split('/').filter(Boolean)
    if (parts.length < 1 || parts.length > 2 || parts.some((p) => !/^[a-zA-Z0-9._-]{1,100}$/.test(p) || p === '.' || p === '..')) {
      return { error: `--claim-target for github must be "owner/repo" or "username" (got "${rawTarget}")` }
    }
    s = parts.join('/').toLowerCase()
  } else if (plat.id === 3) {
    s = s.replace(/^@+/, '').toLowerCase()
    if (!/^[a-z0-9_.-]{2,40}$/.test(s)) return { error: `--claim-target invalid Binance Square handle "${rawTarget}"` }
  }
  const canonical = `${plat.id}:${s}`
  return {
    platformId: plat.id,
    platformSlug: plat.slug,
    platformLabel: plat.label,
    normalized: s,
    targetIdHash: keccak256(toHex(canonical)),
    claimUrl: `https://gang.fun/claim/${plat.slug}/${s}`,
  }
}

export function parseClaimSpec({ platform, target, days, creatorBps, payee }) {
  const t = normalizeClaimTarget(platform, target)
  if (t.error) return t
  const d = days === undefined || days === '' ? 7 : Number(days)
  if (!Number.isInteger(d) || d < 3 || d > 30) {
    return { error: '--claim-days must be a whole number between 3 and 30 (default 7)', got: days }
  }
  const bps = creatorBps === undefined || creatorBps === '' ? 0 : Number(creatorBps)
  if (!Number.isInteger(bps) || bps < 0 || bps > 2000) {
    return { error: '--claim-creator-bps must be an integer between 0 and 2000 (0%–20%, default 0)', got: creatorBps }
  }
  let payAddr = zeroAddress
  if (payee !== undefined && payee !== '') {
    if (!isAddress(payee) || payee === zeroAddress) {
      return { error: '--claim-payee must be a non-zero 0x address', got: payee }
    }
    payAddr = getAddress(payee)
  }
  return {
    ...t,
    claimDays: d,
    claimDuration: BigInt(d * 86_400),
    creatorBps: bps,
    payee: payAddr,
  }
}

export async function simulateClaim(client, from, to, abi, functionName, args, value = 0n) {
  try {
    const res = await client.simulateContract({ account: from, address: to, abi, functionName, args, value })
    return { ok: true, result: res.result }
  } catch (e) {
    const rev = revertIn(e, abi)
    return { failed: { error: rev?.errorName || e.shortMessage || e.message.split('\n')[0] } }
  }
}

export async function claimOf(read, moduleAddress) {
  try {
    const typeHex = await read(moduleAddress, CLAIM_ABI, 'moduleType')
    const kind = hexToString(typeHex, { size: 32 }).replace(/\0+$/, '')
    if (kind !== CLAIM_TYPE) return null
    const [
      dev, payee, claimToken, claimQuote, platform, targetIdHash, claimDuration, creatorBps,
      token, quote, boundAt, gradAt, effectiveDeadline, canExpire, state,
      pendingClaimant, claimUnlockAt, claimNonce, beneficiary, bountyHeld, buybackLeft, unsplit,
    ] = await Promise.all([
      read(moduleAddress, CLAIM_ABI, 'dev'),
      read(moduleAddress, CLAIM_ABI, 'payee'),
      read(moduleAddress, CLAIM_ABI, 'claimToken'),
      read(moduleAddress, CLAIM_ABI, 'claimQuote'),
      read(moduleAddress, CLAIM_ABI, 'platform'),
      read(moduleAddress, CLAIM_ABI, 'targetIdHash'),
      read(moduleAddress, CLAIM_ABI, 'claimDuration'),
      read(moduleAddress, CLAIM_ABI, 'creatorBps'),
      read(moduleAddress, CLAIM_ABI, 'token'),
      read(moduleAddress, CLAIM_ABI, 'quote'),
      read(moduleAddress, CLAIM_ABI, 'boundAt'),
      read(moduleAddress, CLAIM_ABI, 'gradAt'),
      read(moduleAddress, CLAIM_ABI, 'effectiveDeadline'),
      read(moduleAddress, CLAIM_ABI, 'canExpire'),
      read(moduleAddress, CLAIM_ABI, 'state'),
      read(moduleAddress, CLAIM_ABI, 'pendingClaimant'),
      read(moduleAddress, CLAIM_ABI, 'claimUnlockAt'),
      read(moduleAddress, CLAIM_ABI, 'claimNonce'),
      read(moduleAddress, CLAIM_ABI, 'beneficiary'),
      read(moduleAddress, CLAIM_ABI, 'bountyHeld'),
      read(moduleAddress, CLAIM_ABI, 'buybackLeft'),
      read(moduleAddress, CLAIM_ABI, 'unsplit'),
    ])
    const qAddr = quote !== zeroAddress ? quote : claimQuote
    const [quoteDecimals, quoteSymbol] = await Promise.all([
      read(qAddr, ERC20_META_ABI, 'decimals').then(Number).catch(() => 18),
      read(qAddr, ERC20_META_ABI, 'symbol').catch(() => 'WBNB'),
    ])
    const sIdx = Number(state)
    return {
      module: getAddress(moduleAddress),
      type: CLAIM_TYPE,
      dev,
      payee,
      bound: token !== zeroAddress,
      token: token !== zeroAddress ? token : claimToken,
      quote: qAddr,
      quoteSymbol: quoteSymbol === 'WBNB' ? 'BNB' : quoteSymbol,
      quoteDecimals,
      platform: Number(platform),
      targetIdHash,
      claimDays: Number(claimDuration) / 86_400,
      creatorBps: Number(creatorBps),
      fullBounty: Number(creatorBps) === 0,
      boundAt: Number(boundAt),
      gradAt: Number(gradAt),
      effectiveDeadline: Number(effectiveDeadline),
      canExpire: Boolean(canExpire),
      state: CLAIM_STATE_NAMES[sIdx] ?? 'UNKNOWN',
      pendingClaimant,
      claimUnlockAt: Number(claimUnlockAt),
      claimNonce: claimNonce.toString(),
      beneficiary,
      bountyHeld: formatUnits(bountyHeld, quoteDecimals),
      buybackLeft: formatUnits(buybackLeft, quoteDecimals),
      unsplit: formatUnits(unsplit, quoteDecimals),
    }
  } catch {
    return null
  }
}

export async function runClaimBounty(sub, { opt, flag, out, fail, summarize }) {
  const testnet = flag('testnet')
  const token = opt('token')
  const modFlag = opt('module')
  if (!sub || !['status', 'fund', 'expire', 'finalize', 'bind', 'split', 'burn'].includes(sub)) {
    return fail('usage: gang claim-bounty <status|fund|expire|finalize|bind|split|burn> --token <0x…> [--amount <bnb>] [--testnet]')
  }
  if (!token && !modFlag) return fail('pass --token <0x…> (or --module <0x…>)')
  if (token && !isAddress(token)) return fail('--token must be a 0x address', { got: token })
  if (modFlag && !isAddress(modFlag)) return fail('--module must be a 0x address', { got: modFlag })

  const net = padNets('v3')[testnet ? 'testnet' : 'mainnet']
  if (!net.pad) return fail(NOT_ON_MAINNET)
  const client = createPublicClient({ chain: net.chain, transport: rpcTransport(net.rpcs) })
  const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args })

  let modAddr = modFlag ? getAddress(modFlag) : null
  if (!modAddr) {
    const ctx = { ...net, client, read }
    await atTokenPad(ctx, getAddress(token))
    const tc = await read(ctx.pad, PAD_TAX_ABI, 'taxConfigOf', [getAddress(token)]).catch(() => null)
    if (!tc || tc[3] === zeroAddress) return fail('token has no tax recipient module', { token })
    modAddr = getAddress(tc[3])
  }

  const info = await claimOf(read, modAddr)
  if (!info) return fail(`address ${modAddr} is not a GangClaimModule (claim-burn-v1)`, { module: modAddr })

  if (sub === 'status') return out({ success: true, chainId: Number(net.chainId), ...info })

  const me = walletFor({ chainId: net.chainId }, opt('from'))
  if (sub === 'fund') {
    if (info.quote.toLowerCase() !== String(net.wbnb).toLowerCase()) {
      return fail(`this claim module is quoted in ${info.quoteSymbol} (${info.quote}), not WBNB: native BNB funding only works on WBNB-quoted tokens`, { module: modAddr, quote: info.quote })
    }
    const amt = parseAmount(fail, 'amount', opt('amount'))
    const value = parseEther(amt)
    const sim = await simulateClaim(client, me, modAddr, CLAIM_ABI, 'fundBnb', [], value)
    if (sim.failed) return out({ success: false, ...sim.failed, module: modAddr })
    const data = encodeFunctionData({ abi: CLAIM_ABI, functionName: 'fundBnb', args: [] })
    return out(step({ chainId: net.chainId }, { from: me, to: modAddr, data, value }, {
      action: 'claim-bounty-fund', module: modAddr, amountBnb: amt,
      note: '100% of this BNB goes straight into the target claim bounty vault (0% creator cut).',
    }, flag('calldata'), summarize))
  }

  const fnMap = {
    bind: { fn: 'bind', args: [getAddress(token || info.token)] },
    split: { fn: 'split', args: [] },
    expire: { fn: 'expire', args: [] },
    finalize: { fn: 'finalizeClaim', args: [] },
    burn: { fn: 'burnChunk', args: [0n] },
  }
  const { fn, args } = fnMap[sub]
  const sim = await simulateClaim(client, me, modAddr, CLAIM_ABI, fn, args)
  if (sim.failed) return out({ success: false, ...sim.failed, module: modAddr })
  const data = encodeFunctionData({ abi: CLAIM_ABI, functionName: fn, args })
  return out(step({ chainId: net.chainId }, { from: me, to: modAddr, data }, {
    action: `claim-bounty-${sub}`, module: modAddr, state: info.state,
  }, flag('calldata'), summarize))
}
