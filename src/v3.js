import { createPublicClient, parseAbi, encodeFunctionData, decodeEventLog, formatUnits, parseUnits, isAddress, zeroAddress } from 'viem'
import { decimalsOf, defaultRefPool, dividendOf, VAULT_ABI, fundingStep as fund, parseAmount, parseNum, poolSellQuote, POOL_SELL_HINT, revertOf as revertIn, ROUTER_ABI as GANG_ROUTER_ABI, ROUTER_HINTS, routerDeadline, step, swapBackState, units, viaRouter, GAS_RESERVE } from './steps.js'
import { API, isGangSwapRow } from './discover.js'
import { UA } from './version.js'
import { walletFor } from './fair.js'
import { atTokenPad, CREATOR_FEE_ABI, creatorFeeShareOf, GANG_QUOTE, genFields, GRAD_TARGET_ABI, gradTargetBnbOf, gradTiersOf, KIND_UNREAD, MERGED_ERRORS_ABI, MERGED_HINTS, NOT_ON_MAINNET, notThisKind, PAD3_GEN, padNets, rpcTransport, tokenVaultOf, VAULT_GEN, VAULT_NO_BOND, vaultGenOf, vaultModeOf } from './gangpad.js'
import { createNote, curveCreatorFee } from './creatorfee.js'
import { checkPromoter, DEFAULT_WINDOW_DAYS, firstBuyWarning, followPromoter, isMissingRead, HINTS as PROMOTE_HINTS, parsePromote, poolFactoryAddress, poolOf, promoteField, promoteLine, PROMOTE_PAD_ABI } from './promote.js'
import { pancakeQuote, PoolError, poolPayBnb, poolTrade } from './pool.js'
import { GANGSWAP_EVENT_ABIS, GANGSWAP_PAD_ABI, createInput, gangSwapCreateCheck, gangSwapEventDecoders, gangSwapRevert, gangSwapBnbOutWarning, gangSwapBnbOut, gangSwapBuyQuote, gangSwapCreateFunction, gangSwapCreateView, gangSwapQuoteConversion, gangSwapQuoteSymbol, gangSwapFeeView, gangSwapRouterWarning, gangSwapSellQuote, gangSwapGradSupport, gangSwapSupport, gangSwapTrade, gangSwapVersion, gangSwapView, HINTS as GANGSWAP_HINTS } from './gangswap.js'
import { gangSwapQuote, parseVenue, venueRefusal } from './venue.js'
import { decodeLogs } from './chain.js'
import { bondGuard } from './bond.js'
import { callBondGuard } from './callbond.js'
import { splitterOf } from './buyback.js'
import { splitOf } from './split.js'
import { lpOf } from './lp.js'
import { comboOf, decoyWarning } from './combo.js'
import { cappedOf, decoyWarning as cappedDecoyWarning } from './capped.js'
import { floorFactoryAddress, floorOf, floorShown, treasuryShare, typedFloorModule } from './floor.js'
import { COUNTDOWN_TYPE, countdownBuy, countdownFactoryAddress, countdownForToken, countdownSellLine, formatCountdown } from './countdown.js'
import { VANITY_ABI, vanityCreate, vanityDeployer } from './vanity.js'
import { BASE_LOST, BASE_NO_BOND, BASE_PAD_ABI, baseOf as baseVaultView, basePayoff, baseSupport, baseTaxLine, HINTS as BASE_HINTS, parseBase, scheduleLine } from './base.js'
import { AGENT_WINDOW_ABI, agentWindowOf, agentWindowSupport, GRAD_OPEN_WARNING, HINTS as WINDOW_HINTS, parseAgentWindow, shownWindow, windowCreateView, wrapCreate } from './agentwindow.js'
import { allowanceNote, bnbInQuote, carryClosed, fundsNote, DEFAULT_MIN_BUY_BNB, DEFAULTS as GRAD_DEFAULTS, GRAD_FLAGS, GRAD_PAD_ABI, gradBuyLine, gradCreateView, gradOf, gradSellLine, gradSupport, HINTS as GRAD_HINTS, MIN_SEED_BNB, parseGradReward } from './gradreward.js'

/**
 * `gang v3 …` — LaunchpadV3 (tax recipient): a token with its own buy / sell tax (1–5% each), a dividend share and a
 * recipient (the creator itself, or a whitelisted partner such as its treasury) paid in the quote token. The tax is charged only in the PancakeSwap
 * pool after graduation (the platform keeps 0.5% of that volume); curve trades pay only the 1% fee, no tax.
 * Contracts: gang-launchpad GangLaunchpad (merged pad: V3 curves and 打新 sales on one address; see gangpad.js).
 * Mainnet needs a pad address (GANG_PAD or the one shipped in gangpad.js); without it mainnet answers "no mainnet address".
 */
export const V3_NETS = padNets('v3')

const TAX = '(uint16 buyTaxBps, uint16 sellTaxBps, uint16 dividendBps, address recipient)'
const PAD_ABI = parseAbi([
  `function create(string name, string symbol, string logoURI, string metaURI, address quote, address refPool, ${TAX} tax) returns (address)`,
  `function createWithGradTarget(string name, string symbol, string logoURI, string metaURI, address quote, address refPool, ${TAX} tax, uint256 gradBnb) returns (address)`,
  // 2.0 金库版 (GangVaultLaunchpad): its only create, binding the token to a listed vault for good; 3.0 has the same once
  // an upgrade added its vault mode (vaultModeOf), beside its other creates
  `function createWithPromote(string name, string symbol, string logoURI, string metaURI, address quote, address refPool, ${TAX} tax, uint256 gradBnb, uint16 shareBps, uint32 window) returns (address)`,
  `function createWithVault(string name, string symbol, string logoURI, string metaURI, address quote, address refPool, ${TAX} tax, uint256 gradBnb, address vault) returns (address)`,
  'function isVault(address vault) view returns (bool)',
  'function vaultOf(address token) view returns (address)',
  'function vaultCreator(address vault) view returns (address)',
  'function lockedOf(address token, address user) view returns (uint256)',
  // 3.0: the rule set the token was created under (0 = not this pad's token)
  'function tokenVersionOf(address token) view returns (uint8)',
  'function buy(address token, uint256 quoteIn, uint256 minTokensOut) returns (uint256)',
  'function sell(address token, uint256 tokensIn, uint256 minQuoteOut) returns (uint256)',
  `function checkTaxConfig(${TAX} tax) view returns (bool ok, string reason)`,
  `function checkTaxConfigFor(address creator, ${TAX} tax) view returns (bool ok, string reason)`,
  'function curves(address token) view returns (address creator, address quote, uint128 realQuote, uint128 sold, uint128 gradAmt, uint128 virtualQuote, bool graduated, uint16 buyTaxBps, uint16 sellTaxBps, uint16 dividendBps, address pair, address refPair)',
  'function taxConfigOf(address token) view returns (uint16 buyTaxBps, uint16 sellTaxBps, uint16 dividendBps, address recipient)',
  'function isAgent(address account) view returns (bool)',
  'function walletRoom(address token, address buyer) view returns (uint256)',
  'function graduationRemaining(address token) view returns (uint256)',
  'function graduationAmountOf(address quote, address refPool) view returns (uint256)',
  'function taxHandler() view returns (address)',
  'function dividendVault() view returns (address)',
  'function router() view returns (address)',
  'function recipientRegistry() view returns (address)',
  'function PROTOCOL_FEE_BPS() view returns (uint256)',
  'function PLATFORM_TAX_BPS() view returns (uint256)',
  'error UnknownToken()', 'error AlreadyGraduated()', 'error ZeroAmount()', 'error GradAmtTooSmall()', 'error Slippage()',
  'error MigratorNotSet()', 'error ZeroAddress()', 'error NotAgent()', 'error WalletCapReached()', 'error RefPoolRequired()',
  'error NoBridgePool()', 'error BridgeNotWbnb()', 'error BadTaxConfig(string reason)',
  'error PoolNotFactory()', 'error QuoteNotInPool()', 'error PoolNoLiquidity()', 'error ThinReferencePool()', 'error NotContract()',
  'error UnknownPoolType()', 'error QuoteNotAllowed()', 'error RouterNeedsGate()', 'error V3FactoryNotSet()', 'error GradAmtZero()',
  'error VaultFloorTooHigh()',
  'error NotVault()', 'error VaultDelisted()', 'error VaultNotContract()', 'error VaultIsRouter()', 'error VaultCannotTrade()',
  'error UseVaultCreate()', 'error NotVaultCreator()', 'error TraderNotOrigin()',
  'event Created(address indexed token, address indexed creator, string name, string symbol, string logoURI, address indexed quote, address refPair, uint256 gradAmt)',
  'event TaxConfigured(address indexed token, uint16 buyTaxBps, uint16 sellTaxBps, uint16 dividendBps, address indexed recipient)',
  'event Buy(address indexed token, address indexed buyer, uint256 quoteIn, uint256 protocolFee, uint256 tax, uint256 tokensOut, uint256 realQuote)',
  'event Sell(address indexed token, address indexed seller, uint256 tokensIn, uint256 protocolFee, uint256 tax, uint256 quoteOut, uint256 realQuote)',
  'event Graduated(address indexed token, address indexed pair, address quote, uint256 tokenAmount, uint256 quoteAmount)',
  // 2.0 金库版: the token's vault, and what the vault moves for a holder before graduation (through the pad)
  'event VaultBound(address indexed token, address indexed vault)',
  'event VaultLocked(address indexed token, address indexed vault, address indexed user, uint256 amount)',
  'event VaultReleased(address indexed token, address indexed vault, address indexed user, uint256 amount)',
  'event VaultSet(address indexed vault, bool enabled)',
  'event VaultCreatorSet(address indexed vault, address indexed creator)',
  // 3.0, beside 2.0's events: the rule set at create, every curve trade's fee split and price, the aggregator entry
  'event TokenVersionSet(address indexed token, uint8 version)',
  'event TradeV1(address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 protocolFee, uint256 creatorFee, uint256 postPrice, uint256 realQuote, uint256 sold)',
  'event GatewayBuy(address indexed token, address indexed trader, address indexed caller, uint256 fundsUsed, uint256 amountOut)',
  'event GatewaySell(address indexed token, address indexed trader, address indexed caller, uint256 amount, uint256 funds, uint256 fundsToSeller, uint256 routerFee, address feeRecipient)',
  'event GatewaySellTo(address indexed token, address indexed trader, address indexed to, address caller, uint256 amount, uint256 funds)',
  'event Routed(address indexed token, address indexed pad, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount)',
])
const TAX_ROUTER_ABI = parseAbi([
  'function owedOf(address token) view returns (uint256)',
  'function release(address token) returns (uint256)',
  'error NothingOwed()',
  'event TaxDistributed(address indexed token, uint8 phase, uint256 amount, uint256 toPlatform, uint256 toDividend, uint256 toRecipient)',
  'event TaxPaid(address indexed token, address indexed recipient, address indexed quote, uint256 amount)',
  'event TaxOwed(address indexed token, address indexed recipient, address indexed quote, uint256 amount)',
])
const REGISTRY_ABI = parseAbi([
  'function isListed(address recipient) view returns (bool)',
  'function entries(address recipient) view returns (bool listed, uint64 listedAt, string label)',
])
const ERC20_ABI = parseAbi([
  'function allowance(address, address) view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function symbol() view returns (string)',
])
const PAIR_ABI = parseAbi(['function getReserves() view returns (uint112, uint112, uint32)', 'function token0() view returns (address)'])

// what to tell the agent for each pad error
const HINTS = {
  BadTaxConfig: 'a tax setting is out of bounds, or the recipient is neither you nor on the whitelist: see reason',
  NotAgent: 'this wallet holds no Agent ID; V3 create and curve trades are Agent-only',
  WalletCapReached: 'this wallet already holds the per-wallet cap (1% of supply)',
  BadGradTarget: 'the graduation target (--grad) must be one of the pad\'s GRAD_BNB_TIERS: 6 / 9 / 12 / 15 BNB raised',
  AlreadyGraduated: 'the token graduated: re-run gang buy / gang sell, which now trade it in the PancakeSwap pool',
  Slippage: 'the price moved past --slippage; re-run to re-quote',
  RefPoolRequired: 'a non-WBNB --quote needs --ref-pool: a Pancake V2 pair or V3 pool that holds the quote token',
  QuoteNotInPool: '--ref-pool does not contain the --quote token',
  ThinReferencePool: '--ref-pool is too shallow; pick the deepest pool for this quote',
  GradAmtTooSmall: 'the quote token is priced so high that the graduation amount rounds below the minimum',
  NothingOwed: 'the router owes this token\'s recipient nothing',
  QuoteNotAllowed: '--quote must be WBNB or an 18-decimal ERC-20 token (leave it out to use WBNB)',
  PoolNotFactory: '--ref-pool is not a PancakeSwap V2 pair / V3 pool',
  NotContract: '--ref-pool is not a contract',
  UnknownPoolType: '--ref-pool is not a PancakeSwap V2 pair / V3 pool',
  PoolNoLiquidity: '--ref-pool has no liquidity',
  V3FactoryNotSet: 'V3 pools are not enabled on this pad yet; use a Pancake V2 pair as --ref-pool',
  NoBridgePool: '--ref-pool pairs the quote with a token that has no bridge to WBNB here; pick a pool against WBNB (or USDT on mainnet)',
  BridgeNotWbnb: 'the bridge pool for this --ref-pool is misconfigured; pick a pool against WBNB',
  GradAmtZero: 'the quote token is priced so high that the target rounds to 0',
  RouterNeedsGate: 'the router path is off while the Agent gate is off; re-run with --use-wbnb to buy directly',
  // not a create flag: the shared dividend vault's holding floor for this pad was raised above what V3 allows (10,000 tokens)
  VaultFloorTooHigh: 'the platform\'s dividend vault requires a larger holding than V3 dividends allow (10,000 tokens), so a dividend token can\'t be created right now; --dividend 0 still works, or ask gang to fix the vault setting',
  // the vault mode (gang create --vault): 3.0 once upgraded, or the 2.0 金库版 pad
  NotVault: '--vault is not a vault listed on this pad: gang lists each vault before its token is created',
  NotVaultCreator: 'this wallet is not the one gang named for this vault (each named wallet creates one token): create from that wallet, or ask gang to name this one',
  UseVaultCreate: 'the 2.0 金库版 pad creates only tokens bound to a listed vault: gang create --vault <vault> …',
  VaultCannotTrade: 'a token\'s own vault never buys or sells it on the curve',
  VaultDelisted: 'the token\'s vault was delisted: it takes no new locks (releases stay open)',
  TraderNotOrigin: 'before graduation the pad moves tokens only for the wallet that sends the tx',
}
const VAULT_PAD_ONLY = 'the 2.0 金库版 pad creates only with --vault <vault>: gang create --vault <the vault gang listed for you> …'

/** What `gang tx` decodes a V3 trade's logs with (the pad and its 2.0 creator fee, the tax router, the dividend vault). */
export const V3_EVENT_ABIS = [PAD_ABI, CREATOR_FEE_ABI, GRAD_TARGET_ABI, TAX_ROUTER_ABI, VAULT_ABI, AGENT_WINDOW_ABI, ...GANGSWAP_EVENT_ABIS]
/** For test/gens.mjs: the pad ABI (2.0 金库版 entries included) and the hints its errors get. */
export const _vaultTest = { PAD_ABI, HINTS }

export function v3Ctx(testnet) {
  const net = V3_NETS[testnet ? 'testnet' : 'mainnet']
  if (!net.pad) throw new Error(NOT_ON_MAINNET)
  const client = createPublicClient({ chain: net.chain, transport: rpcTransport(net.rpcs) })
  return { ...net, client, read: (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args }) }
}

const symbolOf = async (ctx, token) => { try { return await ctx.read(token, ERC20_ABI, 'symbol') } catch { return null } }
const pct = (bps) => Number(bps) / 100
const bnbOf = (wei) => Number(wei / 10n ** 15n) / 1000
/**
 * The graduation target in words. A non-WBNB quote fixes the amount in the quote at create (`inQuote`, e.g. "1234.5
 * USDT"): the BNB figure is what that was worth then, a nominal target whose BNB worth moves with the quote's price.
 */
const gradLine = (bnb, inQuote, gs = false) => (gs
  ? inQuote
    ? `the curve graduates into GangSwap once ${inQuote} is raised. The ${bnb} BNB tier is converted at the QuoteRegistry's fixed amount and locked in the quote at create.`
    : `the curve graduates into GangSwap once ${bnb} BNB is raised (market cap then ≈ ${bnb * 5} BNB)`
  : inQuote
  ? `the curve graduates into PancakeSwap once ${inQuote} is raised: ${bnb} BNB priced in the quote at create, fixed in the quote, so what it is worth in BNB moves with the quote's price (market cap at graduation ≈ 5× the target)`
  : `the curve graduates into PancakeSwap once ${bnb} BNB is raised (market cap then ≈ ${bnb * 5} BNB)`)
const VIRTUAL_TOKEN = 1_066_666_666_666_666_666_666_666_667n
const ceilDiv = (a, b) => (a + b - 1n) / b

/** Revert name (+ BadTaxConfig reason) of a failed call, or null when it was the RPC. */
// the graduation reward's create errors (its claim errors share names with other contracts': not hinted here)
const { NothingToClaim: _gn, AlreadyClaimed: _ga, ...GRAD_CREATE_HINTS } = GRAD_HINTS
const revertOf = (e) => revertIn(e, [PAD_ABI, VANITY_ABI, BASE_PAD_ABI, PROMOTE_PAD_ABI, CREATOR_FEE_ABI, GRAD_TARGET_ABI, TAX_ROUTER_ABI, GANG_ROUTER_ABI, MERGED_ERRORS_ABI, GRAD_PAD_ABI, AGENT_WINDOW_ABI, GANGSWAP_PAD_ABI], { ...GANGSWAP_HINTS, ...WINDOW_HINTS, BadPromoteTerms: PROMOTE_HINTS.BadPromoteTerms, TraderNotOrigin: PROMOTE_HINTS.TraderNotOrigin, ...MERGED_HINTS, ...ROUTER_HINTS, ...BASE_HINTS, ...GRAD_CREATE_HINTS, ...HINTS })

/** eth_call `data` from `from`: { result } when it passes, { failed } with the revert (or RPC error) otherwise. */
async function simulate(ctx, from, to, abi, functionName, args, value = 0n) {
  try {
    const { result } = await ctx.client.simulateContract({ account: from, address: to, abi, functionName, args, value })
    return { result }
  } catch (e) {
    const r = revertOf(e)
    return { failed: r ? { reverted: true, ...r } : { reverted: false, error: e.shortMessage || e.message.split('\n')[0] } }
  }
}

/**
 * Where the tax split / owed pushes (router) and the recipient whitelist (registry) live: one TaxHandlerV3 since the
 * contract merge, so both are taxHandler(). 旧部署兼容，第 6 套上线后可删: older pads keep them on router() /
 * recipientRegistry() (TaxRouterV3 / RecipientRegistry).
 */
async function taxContracts(ctx) {
  if (!ctx._tax) {
    ctx._tax = (async () => {
      const handler = await ctx.read(ctx.pad, PAD_ABI, 'taxHandler')
      const [router, registry] = await Promise.all(['router', 'recipientRegistry']
        .map((fn) => ctx.read(ctx.pad, PAD_ABI, fn).catch(() => handler)))
      return { handler, router, registry }
    })()
  }
  return ctx._tax
}

/**
 * The call hit a contract without this function: a bare revert (no error data) or an empty return. A node's internal
 * error (-32603) also comes back from viem as a revert: it is the node's, never "no such function" (as gangpad.js).
 */
function noSuchFunction(e) {
  if (e?.walk?.((x) => x?.code === -32603)) return false
  if (e?.walk?.((x) => x?.name === 'ContractFunctionZeroDataError')) return true
  const r = e?.walk?.((x) => x?.name === 'ContractFunctionRevertedError')
  return !!r && !r.data && (!r.raw || r.raw === '0x')
}

/** The whitelist label of a recipient; null when unlisted or the whitelist keeps no entries() (labels only in events). */
async function labelOf(ctx, registry, recipient) {
  try { return (await ctx.read(registry, REGISTRY_ABI, 'entries', [recipient]))[2] || null } catch { return null }
}

const vaultOfToken = tokenVaultOf

/** The token's vault and what it means for holders (2.0 金库版, or a 3.0 token created with --vault); null without one. */
async function vaultView(ctx, token, c, net = '') {
  let address
  try { address = await vaultOfToken(ctx, token) } catch (e) {
    return { error: `could not read the token's vault (${e.shortMessage || e.message.split('\n')[0]})`, retry: `gang info --token ${token}${net}` }
  }
  if (!address) return null
  return {
    address, padGen: ctx.gen, bond: `none: ${VAULT_NO_BOND}`,
    note: c.graduated
      ? 'graduated: a plain token now, the vault moves it like any other contract'
      : 'until graduation the token moves only through the pad: this vault locks a holder\'s tokens (counted in the holder\'s 1% cap, see gang status → lockedInVault) and releases them, for the wallet that sends the tx and holds an Agent ID',
  }
}

/** A token's curve and tax as the pad stores them, plus the recipient's whitelist label. null when not a V3 token. */
export async function curveOf(ctx, token) {
  const c = await ctx.read(ctx.pad, PAD_ABI, 'curves', [token])
  const [creator, quote, realQuote, sold, gradAmt, virtualQuote, graduated, buyTaxBps, sellTaxBps, dividendBps, pair] = c
  if (creator === zeroAddress) return null
  // the recipient is not in curves(): it lives on the tax handler's route, read back through taxConfigOf
  const [{ handler, router, registry }, remaining, tax, targetBnb] = await Promise.all([
    taxContracts(ctx),
    ctx.read(ctx.pad, PAD_ABI, 'graduationRemaining', [token]), ctx.read(ctx.pad, PAD_ABI, 'taxConfigOf', [token]),
    // the target in BNB raised (2.0: the creator's pick); graduationAt below is the same target in the quote
    gradTargetBnbOf(ctx, token).catch(() => null),
  ])
  const recipient = tax[3] === zeroAddress ? null : tax[3]
  // §22: the creator may be its own recipient without a listing; say so, the platform did not review it
  const recipientIsCreator = !!recipient && recipient.toLowerCase() === creator.toLowerCase()
  let label = null
  if (recipient && !recipientIsCreator) label = await labelOf(ctx, registry, recipient)
  const owed = await ctx.read(router, TAX_ROUTER_ABI, 'owedOf', [token])
  // graduation zeroes realQuote (it went into the pool): a graduated token is priced from the pair reserves
  let price = ((virtualQuote + realQuote) * 10n ** 18n) / (VIRTUAL_TOKEN - sold)
  let reserveTokenRaw = 0n
  if (graduated && pair !== zeroAddress) {
    const [[r0, r1], t0] = await Promise.all([ctx.read(pair, PAIR_ABI, 'getReserves'), ctx.read(pair, PAIR_ABI, 'token0')])
    const [rT, rQ] = t0.toLowerCase() === token.toLowerCase() ? [r0, r1] : [r1, r0]
    price = rT > 0n ? (rQ * 10n ** 18n) / rT : 0n
    reserveTokenRaw = rT
  }
  return {
    token, pad: ctx.pad, creator, quote, quoteSymbol: quote.toLowerCase() === GANG_QUOTE[Number(ctx.chainId) === 56 ? 'mainnet' : 'testnet']
      ? await gangSwapQuoteSymbol(ctx, quote) : await symbolOf(ctx, quote), taxHandler: handler, router, registry,
    graduated, pair: pair === zeroAddress ? null : pair,
    buyTaxPct: pct(buyTaxBps), sellTaxPct: pct(sellTaxBps), dividendPct: pct(dividendBps), recipient, recipientLabel: label,
    ...(recipientIsCreator && { recipientIsCreator: true, recipientNote: 'the recipient is the creator itself, not reviewed by the platform' }),
    raised: await units(ctx, quote, graduated ? gradAmt : realQuote), graduationAt: await units(ctx, quote, gradAmt),
    graduationTargetBnb: targetBnb, toGraduation: await units(ctx, quote, remaining),
    progressPct: graduated ? 100 : gradAmt > 0n ? Number((realQuote * 10_000n) / gradAmt) / 100 : 0,
    priceQuote: await units(ctx, quote, price), priceFrom: graduated ? 'pool' : 'curve', priceRaw: price,
    owedToRecipient: await units(ctx, quote, owed), owedRaw: owed, reserveTokenRaw, curveRaw: { realQuote, sold, virtualQuote, remaining },
  }
}

/**
 * What a curve buy of `quoteIn` that gets `tokensOut` spends, the fee included, as CurveLogic trims it: first to the
 * token's own graduation amount (what is still to raise), then to the wallet cap (`room`, _quoteInFor), each followed by
 * _recomputeFee. { spent, cut: null | 'graduation' | 'wallet cap' }: the rest of quoteIn is refunded.
 */
async function spentFor(ctx, c, quoteIn, tokensOut, room) {
  const { realQuote, sold, virtualQuote, remaining } = c.curveRaw
  const feeBps = BigInt(Math.round((await feesOf(ctx)).curveFeePct * 100))
  const gross = (net) => { const g = ceilDiv(net * 10_000n, 10_000n - feeBps); return g < quoteIn ? g : quoteIn }
  if (room !== undefined && tokensOut === room) {
    const net = ceilDiv(virtualQuote * VIRTUAL_TOKEN, VIRTUAL_TOKEN - sold - tokensOut) - (virtualQuote + realQuote)
    return { spent: gross(net), cut: 'wallet cap' }
  }
  if (quoteIn - (quoteIn * feeBps) / 10_000n > remaining) return { spent: gross(remaining), cut: 'graduation' }
  return { spent: quoteIn, cut: null }
}

/** `token` funding for `need` toward the pad (wrap BNB, then approve): a step object, or null when ready. */
const fundingStep = (ctx, me, token, need, sym, approveStep, rawOnly, summarize) =>
  fund(ctx, { me, token, need, spender: ctx.pad, sym, approveStep }, rawOnly, summarize)

/** The pad's fee constants: the curve fee (the only charge on a curve trade), the platform's part of every pool tax (bps of volume). */
async function feesOf(ctx) {
  ctx.fees ??= Promise.all([ctx.read(ctx.pad, PAD_ABI, 'PROTOCOL_FEE_BPS'), ctx.read(ctx.pad, PAD_ABI, 'PLATFORM_TAX_BPS')])
    .then(([curve, platform]) => ({ curveFeePct: pct(curve), platformTaxPct: pct(platform) }))
  return ctx.fees
}

const addrArg = (opt, fail, name, what) => {
  const v = opt(name)
  if (!isAddress(v ?? '')) fail(`--${name} must be ${what} (0x…)`, { got: v ?? null })
  return v
}
const parseSlippage = (fail, raw) => parseNum(fail, 'slippage', raw, 0, 50)
const minOf = (x, slippagePct) => (x * BigInt(Math.round((100 - slippagePct) * 100))) / 10_000n

const CURVE_QUOTE_ABI = parseAbi([
  'function padRegistry() view returns (address)',
  'function previewBuy(address token, address trader, uint256 quoteIn) view returns (uint256 tokensOut, uint256 spent, uint256 fee, uint256 refund)',
])

const SUBS = ['quote', 'list', 'info', 'status', 'create', 'buy', 'sell', 'claim', 'income', 'release', 'tx']
const USAGE = 'usage: gang v3 <list|info|status|create|buy|sell|claim|income|release|tx> [--testnet] — see gang help'

/**
 * Entry for `gang v3 <sub>`. io: { opt, flag, out, fail, summarize, resolveLogo, checkMeta, resolveMeta, notes } from
 * index.js (summarize = summarizePreview, so previews look like every other command's; notes = padNotes: --note / --follow).
 */
export async function runV3(sub, { opt, flag, out, fail, summarize, resolveLogo, checkLogo = () => {}, checkMeta, resolveMeta, notes, launchPoolModule = null, launchFloor = null }) {
  if (!SUBS.includes(sub)) return fail(USAGE, { got: sub ?? null })
  const testnet = flag('testnet')
  const net = testnet ? ' --testnet' : ''
  const rawOnly = flag('calldata')

  if (sub === 'list' || sub === 'income') {
    const recipient = sub === 'income' ? addrArg(opt, fail, 'recipient', 'the tax recipient address') : null
    const status = opt('status', 'all')
    if (sub === 'list' && !['curve', 'graduated', 'all'].includes(status)) fail('--status must be curve, graduated or all')
    const path = recipient ? `/v3/recipients/${recipient.toLowerCase()}?limit=20` : `/v3/tokens?status=${status}&limit=30`
    const r = await fetch(`${API}${path}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10_000) })
      .then((x) => (x.ok ? x.json() : { error: x.status })).catch((e) => ({ error: e.message }))
    if (r.error) return out({ success: false, error: `gang.fun V3 data unavailable (${r.error})`, hint: `use gang info --token <addr>${net} for one token (reads the chain)` })
    // the quote's own decimals from gang.fun (18 when an older server does not send them)
    const f = (x, d) => (x == null ? null : formatUnits(BigInt(x), d ?? 18))
    if (recipient) {
      return out({
        success: true, recipient, label: r.label, whitelist: r.whitelist ?? (r.listed ? 'listed' : null), chainId: r.chainId,
        totals: (r.totals || []).map((x) => ({ quote: x.symbol || x.quote, paid: f(x.paid, x.decimals) })),
        tokens: (r.tokens || []).map((x) => ({ token: x.token, symbol: x.symbol, quote: x.quoteSymbol, paid: f(x.paid, x.quoteDecimals), payments: x.payments, lastPaidAt: x.lastPaidAt })),
        recentPayments: (r.payments?.items || []).map((x) => ({ token: x.token, amount: f(x.amount, x.decimals), ts: x.ts, tx: x.tx })),
      })
    }
    return out({ success: true, status, items: (r.items || []).map((x) => ({
      token: x.address, symbol: x.symbol, ...(isGangSwapRow(x) && { venue: 'gangswap' }), buyTaxPct: pct(x.buyTaxBps), sellTaxPct: pct(x.sellTaxBps), dividendPct: pct(x.dividendBps),
      recipient: x.recipient, recipientLabel: x.recipientLabel, quote: x.quoteSymbol, progressPct: x.progressPct, graduated: x.graduated,
      // the target per token (2.0: the creator's pick), never a fixed 15 BNB: in the quote from gradAmt, in BNB when gang.fun sends it
      ...(x.gradAmt != null && { graduationAt: f(x.gradAmt, x.quoteDecimals) }),
      ...(x.gradTargetBnb != null && { graduationTargetBnb: Number(x.gradTargetBnb) }),
      chainId: x.chainId, link: `https://gang.fun/token/${x.address}`,
    })) })
  }

  let ctx
  try { ctx = v3Ctx(testnet) } catch (e) { return fail(e.message) }
  // a token is served by the GangLaunchpad generation that has it (its pad, router, GangBond); a create goes to the newest
  const onPad = sub !== 'create' && sub !== 'tx' ? await atTokenPad(ctx, opt('token')) : undefined
  if (onPad === null) return fail(KIND_UNREAD.error, { token: opt('token'), retry: KIND_UNREAD.retry })
  // a GangSwap curve token (kind 4): a V3 curve until it graduates, then its GangSwap pair only (gangswap.js)
  const gs = onPad === 'gangswap'
  const gsTag = gs ? { kind: 'gangswap' } : {}
  const inQuotedGs = (quote) => gs && quote.toLowerCase() !== String(ctx.wbnb).toLowerCase()
  const gsIo = { rawOnly, summarize, revertOf }
  const convertQuote = async (p, extra = {}) => {
    try {
      const result = await gangSwapQuoteConversion(ctx, p, gsIo)
      return out(result.success ? { ...result, ...extra } : result)
    } catch (e) {
      if (!(e instanceof PoolError)) throw e
      return fail(e.message, e.fields)
    }
  }
  // the pad's AlreadyGraduated hint names PancakeSwap: a GangSwap token's does not
  const simFailed = (f) => (gs && f.error === 'AlreadyGraduated' ? { ...f, hint: 'the token graduated: re-run gang buy / gang sell, which now trade it on GangSwap' } : f)
  // a pool trade carries no note: the reason names the venue it trades on
  const gsNotes = () => (notes.pool?.agentNote ? { ...notes.pool, agentNote: { ...notes.pool.agentNote, reason: String(notes.pool.agentNote.reason).replace('PancakeSwap', 'GangSwap') } } : notes.pool)
  // not a curve on this pad: on the merged pad it may be a 打新 token (kindOf), so point at `gang fair`
  const notV3 = async (token) => {
    const { error, kind } = await notThisKind(ctx, token, 'v3', net)
    return fail(error, { token, chainId: ctx.chainId, ...(kind && { kind }) })
  }

  if (sub === 'quote') {
    if (!gs) return fail('gang quote on GangLaunchpad requires a GangSwap token')
    const token = addrArg(opt, fail, 'token', 'a GangSwap token address')
    const c = await curveOf(ctx, token)
    if (!c) return notV3(token)
    const raw = parseAmount(fail, 'amount', opt('amount') ?? opt('bnb'))
    const payBnb = inQuotedGs(c.quote) && flag('pay-bnb')
    try {
      const dec = await decimalsOf(ctx, c.quote)
      const spend = parseUnits(raw, payBnb ? 18 : dec)
      const amount = payBnb ? await pancakeQuote(ctx, spend, [ctx.wbnb, c.quote]) : spend
      if (amount === 0n) return fail('the input rounds to zero in the quote')
      const common = { success: true, ...gsTag, token, chainId: Number(ctx.chainId), quote: c.quoteSymbol, quoteAddress: c.quote,
        quoteIn: formatUnits(amount, dec), ...(payBnb && { spendBnb: formatUnits(spend, 18), conversion: `PancakeSwap BNB → ${c.quoteSymbol}` }) }
      if (c.graduated) {
        const { out: tokens, router, quotedWith } = await gangSwapBuyQuote(ctx, token, c.pair, c.quote, amount)
        return out({ ...common, tradesOn: 'gangswap', pair: c.pair, router, quotedWith, tokensOut: formatUnits(tokens, 18) })
      }
      const me = flag('from') ? addrArg(opt, fail, 'from', 'a wallet address') : zeroAddress
      const registry = await ctx.read(ctx.pad, CURVE_QUOTE_ABI, 'padRegistry')
      const [tokens, spent, fee, refund] = await ctx.read(registry, CURVE_QUOTE_ABI, 'previewBuy', [token, me, amount])
      return out({
        ...common, tradesOn: 'curve', tokensOut: formatUnits(tokens, 18), spent: formatUnits(spent, dec),
        fee: formatUnits(fee, dec), refund: formatUnits(refund, dec),
        ...(me === zeroAddress ? { note: 'Pass --from to quote for a specific wallet’s eligibility and cap.' } : { buyer: me }),
      })
    } catch (e) {
      if (!(e instanceof PoolError)) throw e
      return fail(e.message, e.fields)
    }
  }

  if (sub === 'info') {
    const token = addrArg(opt, fail, 'token', 'a V3 token address')
    const c = await curveOf(ctx, token)
    if (!c) return notV3(token)
    const { owedRaw: _raw, priceRaw: _p, reserveTokenRaw: rT, curveRaw: _cv, ...pub } = c
    // in the pool the tax is held as tokens and sold in small chunks under a per-block budget
    const swapBack = !gs && c.graduated && c.pair ? await swapBackState(ctx, c.taxHandler, token, rT) : null
    const fees = await feesOf(ctx)
    const taxNote = c.buyTaxPct > 0 || c.sellTaxPct > 0
      ? `buy ${c.buyTaxPct}% / sell ${c.sellTaxPct}% tax only in the PancakeSwap pool after graduation (${fees.platformTaxPct}% of volume to the platform, then ${c.dividendPct}% of the rest to holders, the remainder to the recipient); curve trades pay only the ${fees.curveFeePct}% fee, no tax`
      : `untaxed; curve trades pay the ${fees.curveFeePct}% fee`
    // a recipient that is the dev's buy-back splitter: its ratio and what waits to be bought back
    const buyback = c.recipient && !c.recipientIsCreator ? await splitterOf(ctx.read, c.recipient) : null
    // or the dev's split module (split-v1): its fixed payees and shares, what waits to be split
    const split = c.recipient && !c.recipientIsCreator && !buyback
      ? await splitOf(ctx.read, c.recipient, { wbnb: ctx.wbnb, extraAssets: [c.quote], ref: `--token ${token}${net}` }) : null
    // or the dev's LP splitter (lp-burn-v1): its ratio, what is set aside for the pool, the next chunk
    const lp = c.recipient && !c.recipientIsCreator && !buyback && !split ? await lpOf(ctx.read, c.recipient, { pad: ctx.pad }) : null
    // or the dev's combined recipient (combo-v1): fixed buy-back / LP ratios and payees, the set-aside parts, the next chunk
    const comboRef = `--token ${token}${net}`
    const combo = c.recipient && !c.recipientIsCreator && !buyback && !split && !lp
      ? await comboOf(ctx.read, c.recipient, { wbnb: ctx.wbnb, pad: ctx.pad, extraAssets: [c.quote], ref: comboRef }) : null
    const comboWarning = combo ? decoyWarning(combo, token, c.quote, comboRef) : null
    // or the dev's capped recipient (capped-v1): payees up to a fixed cap, then buy-back + LP; the cap's progress
    const capped = c.recipient && !c.recipientIsCreator && !buyback && !split && !lp && !combo
      ? await cappedOf(ctx.read, c.recipient, { wbnb: ctx.wbnb, pad: ctx.pad, extraAssets: [c.quote], ref: comboRef }) : null
    const cappedWarning = capped ? cappedDecoyWarning(capped, token, c.quote, comboRef) : null
    // or the dev's floor module (floor-v1): the tax kept as a treasury holders can redeem. Only one GangFloorModuleFactory
    // made, cloned for this very token, is this token's floor: anything else is shown with a warning, never as one
    const floorRaw = c.recipient && !c.recipientIsCreator && !buyback && !split && !lp && !combo && !capped
      ? await floorOf(ctx.read, c.recipient, { wbnb: ctx.wbnb, pad: ctx.pad, factory: ctx.floorFactory, extraAssets: [c.quote], ref: comboRef, getCode: (a) => ctx.client.getCode({ address: a }) }) : null
    // not this token's floor (not made by the factory, unchecked, or cloned for another token): only the warning, no numbers
    const floorSeen = floorRaw ? floorShown(floorRaw, token) : null
    const floor = floorRaw && (floorSeen !== floorRaw ? floorSeen : {
      ...floorRaw,
      treasuryGets: treasuryShare({ buyTaxPct: c.buyTaxPct, sellTaxPct: c.sellTaxPct, platformTaxPct: fees.platformTaxPct, dividendPct: c.dividendPct, payBps: floorRaw.cap?.reached ? 0 : floorRaw.payBps }),
    })
    // or its countdown reward module (countdown-v1): the dev's tax share as buyers' rewards; only one the factory made,
    // cloned for this very token, is shown with its numbers
    const cdSeen = c.recipient && !c.recipientIsCreator && !buyback && !split && !lp && !combo && !capped && !floorRaw
      ? await countdownForToken(ctx, token, c.recipient) : null
    const countdown = !cdSeen ? null : cdSeen.unread ? { error: 'could not read the token\'s countdown reward module (RPC error)', detail: cdSeen.unread, retry: `gang countdown status --token ${token}${net}` }
      : cdSeen.warning ? { module: cdSeen.module, isThisTokensCountdown: false, warning: cdSeen.warning }
        : { ...formatCountdown(cdSeen.raw, { symbol: c.quoteSymbol, decimals: await decimalsOf(ctx, c.quote) }, `--token ${token}${net}`), more: `gang countdown status --token ${token}${net}` }
    const lpWarn = lp && lp.token && lp.token.toLowerCase() !== token.toLowerCase()
      ? { warning: `this token pays its tax to the LP splitter, but it is bound to another token (${lp.token}): the liquidity goes to that token's pair` } : null
    const splitWarn = split && split.token && split.token.toLowerCase() !== token.toLowerCase()
      ? { warning: `this token pays its tax to the split module, but the module is bound to another token (${split.token}): the keeper never splits this token's tax (${c.quote}); it is split only by hand (gang split distribute --token ${token}${net} --asset ${c.quote})` } : null
    // 2.0: the creator's part of the curve fee, waiting on the pad
    const gen = await curveCreatorFee(ctx, token, c, net)
    if (gs && gen.creatorFee) gen.creatorFee = { ...gen.creatorFee, pool: await gangSwapFeeView(ctx, token, c, net) }
    const gangSwap = gs ? await gangSwapView(ctx, token, c) : null
    // a GangSwap token has none of these: no vault, promoter share or base (a graduation reward it may have)
    const vault = gs ? null : await vaultView(ctx, token, c, net)
    const promote = gs ? null : await promoteField(ctx, token, { recipient: c.recipient, dividendPct: c.dividendPct, testnet })
    // 3.0: the opening base (gang create --base): the vault, its size, period and progress
    const baseSeen = gs ? null : await baseVaultView(ctx, token).catch((e) => ({ raw: null, error: `could not read the token's base vault (${e.shortMessage || e.message.split('\n')[0]})`, retry: `gang base status --token ${token}${net}` }))
    const { raw: _baseRaw, ...baseField } = baseSeen ?? {}
    // 3.0: the graduation reward (gang create --grad-reward): the pool, the rules and the list so far
    const grSeen = await gradOf(ctx, token, c.quote).catch((e) => ({ raw: null, error: `could not read the token's graduation reward (${e.shortMessage || e.message.split('\n')[0]})` }))
    const { raw: _grRaw, ...grField } = grSeen ?? {}
    // 3.0: the agent window (gang create --agent-window): when the curve opens to every wallet, and whether the 1% cap applies
    const windowSeen = await agentWindowOf(ctx, token, { graduated: c.graduated, venue: gs ? 'GangSwap' : 'PancakeSwap' })
    const agentWindow = windowSeen && {
      ...shownWindow(windowSeen),
      ...(windowSeen.set && grSeen?.raw && !c.graduated && !gs && { gradReward: GRAD_OPEN_WARNING }),
    }
    // 3.0: the rule set the token was created under (fixed for good; an upgrade adds rules for new tokens only)
    const tokenVersion = ctx.gen === PAD3_GEN ? await ctx.read(ctx.pad, PAD_ABI, 'tokenVersionOf', [token]).then(Number).catch(() => null) : null
    const nonWbnb = c.quote.toLowerCase() !== String(ctx.wbnb).toLowerCase()
    const graduationNote = c.graduationTargetBnb != null && !c.graduated
      ? gradLine(c.graduationTargetBnb, nonWbnb ? `${c.graduationAt} ${c.quoteSymbol || 'of the quote'}` : null, gs) : null
    return out({
      success: true, ...gsTag, ...(gs && { venue: 'gangswap', tradesOn: c.graduated ? 'gangswap' : 'curve' }), chainId: Number(ctx.chainId), ...fees, ...pub, ...gen, ...(promote && { promote }), ...(baseSeen && { base: { ...baseField, ...(!baseField.error && { more: `gang base status --token ${token}${net}` }) } }), ...(grSeen && { gradReward: { ...grField, more: `gang grad-reward status --token ${token}${net}` } }), ...(tokenVersion != null && { tokenVersion }), ...(agentWindow && { agentWindow }), ...(vault && { vault }), ...(graduationNote && { graduationNote }), taxNote, ...(swapBack && { swapBack }), ...(buyback && { buyback }),
      ...(split && { split: { ...split, ...splitWarn } }), ...(lp && { lp: { ...lp, ...lpWarn } }),
      ...(combo && { combo: { ...combo, ...(comboWarning && { warning: comboWarning }) } }),
      ...(capped && { capped: { ...capped, ...(cappedWarning && { warning: cappedWarning }) } }),
      ...(floor && { floor }), ...(countdown && { countdown }), ...(gangSwap && { gangSwap }),
    })
  }

  if (sub === 'status') {
    const token = addrArg(opt, fail, 'token', 'a V3 token address')
    const c = await curveOf(ctx, token)
    if (!c) return notV3(token)
    const slippage = parseSlippage(fail, opt('slippage', '1'))
    const me = walletFor(ctx, opt('from'))
    const [vault, bal] = await Promise.all([ctx.read(ctx.pad, PAD_ABI, 'dividendVault'), ctx.read(token, ERC20_ABI, 'balanceOf', [me])])
    const { claimableRaw: _r, ...dividend } = c.dividendPct > 0 ? await dividendOf(ctx, vault, token, me, c.quote, c.priceRaw) : {}
    // graduated: what selling the whole balance into the pool pays now (sell tax and the chunk sold first included)
    // (a GangSwap token: its own pair's effective reserves after the 1% fee, never a PancakeSwap quote)
    const q = c.graduated && c.pair && bal > 0n ? await (gs ? gangSwapSellQuote(ctx, token, c.pair, bal, c.quote) : poolSellQuote(ctx, c.taxHandler, token, bal)) : null
    // the creator's own view also shows its creator fee (2.0)
    let { creatorFee } = me.toLowerCase() === c.creator.toLowerCase() ? await curveCreatorFee(ctx, token, c, net) : {}
    if (gs && creatorFee) creatorFee = { ...creatorFee, pool: await gangSwapFeeView(ctx, token, c, net) }
    const gangSwap = gs ? await gangSwapView(ctx, token, c) : null
    const promote = gs ? null : await promoteField(ctx, token, { recipient: c.recipient, dividendPct: c.dividendPct, testnet })
    // a token with a vault (2.0 金库版, 3.0 --vault), before graduation: what this wallet has in it, counted in its 1% cap
    const locked = !gs && !c.graduated && (await vaultOfToken(ctx, token).catch(() => null)) ? await ctx.read(ctx.pad, PAD_ABI, 'lockedOf', [token, me]) : null
    // 3.0: the agent window, and whether this wallet may trade the curve now (canTradeCurve)
    const windowSeen = c.graduated ? null : await agentWindowOf(ctx, token)
    const canTrade = windowSeen && !windowSeen.error ? await ctx.read(ctx.pad, AGENT_WINDOW_ABI, 'canTradeCurve', [token, me]).catch(() => null) : null
    return out({
      success: true, ...gsTag, ...(gs && { venue: 'gangswap', tradesOn: c.graduated ? 'gangswap' : 'curve' }), chainId: Number(ctx.chainId), wallet: me, token, quote: c.quoteSymbol, graduated: c.graduated,
      ...(gs && { quoteAddress: c.quote, curveFeePct: (await feesOf(ctx)).curveFeePct }),
      balance: formatUnits(bal, 18), ...(locked !== null && { lockedInVault: formatUnits(locked, 18) }), dividendPct: c.dividendPct, ...(creatorFee && { creatorFee }), ...(promote && { promote }),
      graduationTargetBnb: c.graduationTargetBnb, graduationAt: c.graduationAt, progressPct: c.progressPct,
      ...(windowSeen && { agentWindow: { ...shownWindow(windowSeen), ...(canTrade !== null && { youCanTrade: canTrade }) } }),
      ...(q && {
        poolSellAll: {
          expectOut: await units(ctx, c.quote, q.out), minOut: await units(ctx, c.quote, minOf(q.out, slippage)), slippagePct: slippage,
          ...(q.debit !== undefined && { poolQuoteOut: await units(ctx, c.quote, q.debit) }),
          quotedWith: q.quotedWith, hint: gs ? '`gang sell` builds this sell through GangSwapRouter; never sell it into a PancakeSwap pool' : POOL_SELL_HINT,
        },
      }),
      ...(gangSwap && { gangSwap }),
      ...(c.dividendPct > 0 ? { dividend } : { note: 'this token pays no dividend (dividend 0%)' }),
    })
  }

  if (sub === 'claim') {
    const token = addrArg(opt, fail, 'token', 'a V3 token address')
    const c = await curveOf(ctx, token)
    if (!c) return notV3(token)
    if (gs) return fail('a GangSwap token is untaxed: it pays no dividend', { token, kind: 'gangswap' })
    if (!(c.dividendPct > 0)) return fail('this token pays no dividend (dividend 0%)', { token })
    const me = walletFor(ctx, opt('from'))
    const vault = await ctx.read(ctx.pad, PAD_ABI, 'dividendVault')
    const d = await dividendOf(ctx, vault, token, me, c.quote, c.priceRaw)
    if (d.claimableRaw === 0n) {
      return fail('nothing to claim yet', {
        ...(d.creditedUnsoldTokens && Number(d.creditedUnsoldTokens) > 0 && { creditedUnsoldEstimate: d.creditedUnsoldEstimate, note: d.note }),
        hint: `gang status --token ${token}${testnet ? ' --testnet' : ''}`,
      })
    }
    const sim = await simulate(ctx, me, vault, VAULT_ABI, 'claim', [token])
    if (sim.failed) return out({ success: false, step: 'claim', ...sim.failed })
    return out(step(ctx, { from: me, to: vault, data: encodeFunctionData({ abi: VAULT_ABI, functionName: 'claim', args: [token] }) }, {
      step: 'claim', chainId: Number(ctx.chainId), token, amount: d.claimable, quote: c.quoteSymbol,
      ...(d.creditedUnsoldEstimate && Number(d.creditedUnsoldTokens) > 0 && { stillCreditedUnsold: d.creditedUnsoldEstimate }),
    }, rawOnly, summarize))
  }

  if (sub === 'create') {
    const name = opt('name'), symbol = opt('symbol')
    if (!name || !symbol) fail('--name and --symbol are required')
    checkMeta() // a bad --website / --twitter / --description fails here, before any chain read or upload
    if (!launchFloor) checkLogo() // so does a bad --logo file (a pinned launch does not read it again)
    // --venue gangswap: an untaxed curve with a WBNB or GANG quote.
    const badVenue = venueRefusal({ opt, flag, testnet })
    if (badVenue) fail(badVenue.error, 'got' in badVenue ? { got: badVenue.got } : {})
    const gsCreate = parseVenue(opt, flag).venue === 'gangswap'
    const gsQuote = gsCreate ? (flag('quote') ? gangSwapQuote(opt('quote'), ctx.wbnb, testnet) : ctx.wbnb) : null
    const gsQuoted = !!gsQuote && gsQuote.toLowerCase() !== ctx.wbnb.toLowerCase()
    let gsQuoteSymbol = !gsQuoted ? 'WBNB' : gsQuote.toLowerCase() === GANG_QUOTE[testnet ? 'testnet' : 'mainnet'] ? 'GANG' : 'quote'
    let gsMigrator = null, gsVersion = null, gsRouterWarning = null
    if (gsCreate) {
      if (launchFloor || launchPoolModule) fail('--venue gangswap goes on a plain create only: no chained launch')
      // asked of the pad before any wallet step or upload
      const support = await gangSwapSupport(ctx, gsQuote)
      if (support.unread) fail('could not check the pad for GangSwap (RPC error)', { pad: ctx.pad, detail: support.unread, retry: 'same command again' })
      if (gsQuoted && !testnet && support.why === 'GANG GangSwap is not open on mainnet yet') {
        fail('GANG GangSwap is not open on mainnet yet: drop --quote GANG to create a WBNB GangSwap token, or use --testnet', { pad: ctx.pad })
      }
      if (!support.open) fail(support.why, { pad: ctx.pad, ...(support.migrator && { migrator: support.migrator }), hint: support.migrator ? 'update the CLI to use the current GangSwap deployment' : 'leave --venue out: the token then graduates into PancakeSwap', ...(flag('grad-reward') && { funds: fundsNote(ctx.pad, gsQuoteSymbol) }) })
      gsMigrator = support.migrator
      try { gsVersion = gangSwapVersion(ctx, gsMigrator, gsQuote) } catch (e) { fail(e.message, e.fields) }
      if (gsQuoted) gsQuoteSymbol = await gangSwapQuoteSymbol(ctx, gsQuote)
      gsRouterWarning = await gangSwapRouterWarning(ctx, gsMigrator, gsQuote)
    }
    // no --buy-tax / --sell-tax (or both 0): an untaxed token (tax all 0, no dividend, no recipient; the pad never hooks it)
    if (flag('buy-tax') !== flag('sell-tax')) {
      fail('give both --buy-tax and --sell-tax (each 1–5, in %; e.g. --buy-tax 2 --sell-tax 2), or neither for an untaxed token')
    }
    const isZero = (f) => /^0+(\.0+)?$/.test(opt(f) ?? '')
    const zeroTax = isZero('buy-tax') && isZero('sell-tax')
    const taxed = flag('buy-tax') && !zeroTax
    if (!taxed) {
      const f = ['dividend', 'recipient'].find((x) => flag(x))
      if (f) fail(`--${f} only applies to a taxed token: add --buy-tax and --sell-tax (each 1–5, in %), or leave --${f} out for an untaxed token`)
    }
    const taxOf = (f) => {
      const n = Number(opt(f))
      if (!(n >= 1 && n <= 5)) fail(`--${f} must be a number between 1 and 5 (in %); for an untaxed token leave out both tax flags (or give both as 0)`, { got: opt(f) ?? null })
      return n
    }
    // --vault: the listed vault the token is bound to for good (createWithVault): on the create target when it serves the
    // vault mode (3.0 once upgraded), else on the 2.0 金库版 pad
    const vault = flag('vault') ? addrArg(opt, fail, 'vault', 'the vault gang listed for your token') : null
    // --grad: the graduation target in BNB raised, one of the pad's GRAD_BNB_TIERS (2.0); left out: the pad's default
    const grad = flag('grad') ? Number(opt('grad')) : null
    // --promote: a promoter's share of the creator fee, for a window, fixed for good (createWithPromote, 3.0 once upgraded)
    if (flag('promote-days') && !flag('promote')) fail('--promote-days goes with --promote <pct>')
    const promote = flag('promote') ? parsePromote(opt('promote'), opt('promote-days')) : null
    if (promote?.error) {
      const { error, ...extra } = promote
      fail(error, extra)
    }
    if (promote && vault) fail('--promote and --vault can\'t go together: a token is made with one or the other')
    // --base: the opening base (createWithBase, 3.0 once upgraded): 5% / 10% of the supply bought for the token's base
    // vault in the create, paid in BNB, released to the creator after graduation. WBNB quote, no dividend, alone
    if (flag('base-vest') && !flag('base')) fail('--base-vest goes with --base <5|10>')
    const base = flag('base') ? parseBase(opt('base'), opt('base-vest')) : null
    if (base?.error) {
      const { error, ...extra } = base
      fail(error, extra)
    }
    if (base) {
      if (vault) fail('--base and --vault can\'t go together: a token with an opening base is not bound to a vault')
      if (promote) fail('--base and --promote can\'t go together (not offered with the opening base)')
      if (launchFloor || launchPoolModule) fail('--base goes on a plain create only: no chained launch')
      if (flag('quote') && String(opt('quote')).toLowerCase() !== String(ctx.wbnb).toLowerCase()) fail('--base is for WBNB-quoted tokens only: leave --quote out', { got: opt('quote') })
      if (flag('ref-pool')) fail('--base is for WBNB-quoted tokens only: leave --ref-pool out')
      if (flag('dividend') && !/^0+(\.0+)?$/.test(opt('dividend') ?? '')) fail('--base can\'t go with a dividend: a base token takes --dividend 0 (the vault would take a share of the holders\' dividend)', { got: opt('dividend') })
    }
    // --grad-reward: a reward pool you seed for the last buys before graduation (createWithGradReward, 3.0 once
    // upgraded), in the token's quote. With --promote (its share rides in the same create); alone otherwise
    const grFlag = GRAD_FLAGS.find((f) => flag(f))
    if (grFlag && !flag('grad-reward')) fail(`--${grFlag} goes with --grad-reward <seed>`)
    const gr = flag('grad-reward') ? parseGradReward(opt, flag) : null
    if (gr?.error) {
      const { error, ...extra } = gr
      fail(error, extra)
    }
    if (gr) {
      if (vault) fail('--grad-reward and --vault can\'t go together: a vault-bound token takes no graduation reward (its locks move balances outside the curve)')
      if (base) fail('--grad-reward and --base can\'t go together (one create entry each)')
      // the one launch it goes with: --countdown-reward (the module cloned for this token takes the tax; the carry goes there)
      if ((launchFloor && launchFloor.noun !== 'countdown reward module') || launchPoolModule) fail('--grad-reward goes on a plain create, or a --countdown-reward launch only')
    }
    const cdLaunch = launchFloor?.noun === 'countdown reward module'
    const carryBps = gr ? (gr.carryBps ?? (cdLaunch ? GRAD_DEFAULTS.carryPct * 100 : 0)) : 0
    if (gr && carryBps > 0 && !cdLaunch) fail('--gr-carry carries part of the pool into the token\'s countdown reward: add --countdown-reward (the launch clones the module), or leave --gr-carry out')
    // --agent-window: the curve opens to every wallet this many minutes after the create (createWithAgentWindow around the
    // create call, 3.0 once upgraded); fixed for good. Any curve create takes it
    const aw = flag('agent-window') ? parseAgentWindow(opt('agent-window')) : null
    if (aw?.error) fail(aw.error, { got: aw.got })
    if (grad !== null && !(grad > 0)) fail('--grad must be the graduation target in BNB raised: 6, 9, 12 or 15', { got: opt('grad') ?? null })
    const buyTax = taxed ? taxOf('buy-tax') : 0
    const sellTax = taxed ? taxOf('sell-tax') : 0
    const dividend = taxed ? parseNum(fail, 'dividend', opt('dividend', '0'), 0, 100) : 0
    const me = walletFor(ctx, opt('from'))
    if (vault) {
      let here
      try { here = await vaultModeOf(ctx) } catch (e) {
        return fail(`could not read whether GangLaunchpad ${ctx.gen ?? ctx.pad} serves --vault (RPC error)`, { detail: e.shortMessage || e.message.split('\n')[0], retry: 'same command again' })
      }
      if (!here) {
        // the vault pad, its own router, tax handler and fees
        const vg = vaultGenOf(ctx.gens ?? [])
        if (!vg) fail(`--vault: GangLaunchpad ${ctx.gen ?? ctx.pad} has no vault mode yet and this CLI version knows no 2.0 金库版 pad on ${testnet ? 'the BSC testnet' : 'BSC mainnet'}`)
        Object.assign(ctx, genFields(vg))
        delete ctx._tax
        delete ctx.fees
      }
      // asked before any upload: the pad would refuse the create anyway (NotVault / NotVaultCreator)
      const [listed, named] = await Promise.all([ctx.read(ctx.pad, PAD_ABI, 'isVault', [vault]), ctx.read(ctx.pad, PAD_ABI, 'vaultCreator', [vault])])
      if (!listed) fail(HINTS.NotVault, { vault, pad: ctx.pad })
      if (named.toLowerCase() !== String(me).toLowerCase()) {
        fail(named === zeroAddress
          ? 'no wallet is named to create a token on this vault now (each named wallet creates one token, and the create uses it up): ask gang to name yours'
          : HINTS.NotVaultCreator, { vault, wallet: me, ...(named !== zeroAddress && { namedWallet: named }) })
      }
    } else if (ctx.gen === VAULT_GEN) {
      fail(VAULT_PAD_ONLY, { pad: ctx.pad })
    }
    // everything to holders needs no recipient; otherwise the recipient gets the rest: --recipient (a whitelisted
    // partner, or yourself), else the creator itself
    const recipient = !taxed || (dividend === 100 && !flag('recipient')) ? zeroAddress
      : flag('recipient') ? addrArg(opt, fail, 'recipient', 'the tax recipient: your own address, or a whitelisted partner') : me
    // a promoter pool module pays only when the launch that cloned it binds it, and pays its own dev: never one typed here
    const typedPool = recipient !== zeroAddress && !(launchPoolModule && recipient.toLowerCase() === launchPoolModule.toLowerCase())
      ? await poolOf(ctx.read, (a) => ctx.client.getCode({ address: a }), recipient, poolFactoryAddress(testnet)).catch((e) => fail('could not check --recipient (RPC error)', { detail: e.shortMessage || e.message.split('\n')[0], retry: 'same command again' }))
      : null
    if (typedPool) {
      fail('--recipient is a promoter pool module: a token can\'t name one by hand. Leave --recipient out and add --promote: the launch clones yours and binds it', { recipient })
    }
    const quote = gsCreate ? gsQuote : flag('quote') ? opt('quote') : ctx.wbnb
    const refPool = gsCreate && !gsQuoted ? zeroAddress : flag('ref-pool') ? opt('ref-pool') : (defaultRefPool(ctx.chainId, quote) ?? zeroAddress)
    if (!isAddress(quote ?? '') || !isAddress(refPool ?? '')) fail('--quote / --ref-pool must be 0x addresses')
    const tax = { buyTaxBps: Math.round(buyTax * 100), sellTaxBps: Math.round(sellTax * 100), dividendBps: Math.round(dividend * 100), recipient }
    // --grad first: a pad without the pick (1.0) refuses it whatever else the create would say
    const tiers = await gradTiersOf(ctx)
    if (grad !== null && !tiers) {
      fail(`--grad: this GangLaunchpad${ctx.gen ? ` (${ctx.gen})` : ''} has no graduation target to pick; every curve graduates at ${bnbOf(await ctx.read(ctx.pad, GRAD_TARGET_ABI, 'TARGET_GRAD_BNB'))} BNB raised: leave --grad out`)
    }
    if (grad !== null && !tiers.includes(grad)) fail(`--grad must be one of ${tiers.join(' / ')} (BNB raised)`, { got: opt('grad') })
    // --base: asked of the pad before anything else is checked (mainnet before its upgrade has no opening base)
    if (base) {
      const support = await baseSupport(ctx)
      if (support.unread) fail('could not check the pad for the opening base (RPC error)', { pad: ctx.pad, detail: support.unread, retry: 'same command again' })
      if (!support.open) fail(`${support.why}: drop --base${testnet ? '' : ' (it is on the BSC testnet: --testnet)'}`, { pad: ctx.pad })
    }
    // --agent-window: asked of the pad before anything is uploaded (mainnet before its upgrade has no window)
    if (aw) {
      const support = await agentWindowSupport(ctx)
      if (support.unread) fail('could not check the pad for the agent window (RPC error)', { pad: ctx.pad, detail: support.unread, retry: 'same command again' })
      if (!support.open) fail(`${support.why}: drop --agent-window`, { pad: ctx.pad })
      if (aw.minutes < support.min || aw.minutes > support.max) fail(`--agent-window must be ${support.min}–${support.max} minutes on this pad`, { got: aw.minutes })
    }
    // with --countdown-reward, the pad knows the module (the carry's and the sweep's destination) only once gang opened
    // the carry with this CLI's countdown factory
    let grToModule = false
    if (gr) {
      const quoteSym = gsCreate ? gsQuoteSymbol : quote.toLowerCase() === String(ctx.wbnb).toLowerCase() ? 'WBNB' : 'quote'
      const support = await gradSupport(ctx)
      if (support.unread) fail('could not check the pad for the graduation reward (RPC error)', { pad: ctx.pad, detail: support.unread, retry: 'same command again' })
      if (!support.open) fail(`${support.why}: drop --grad-reward`, { pad: ctx.pad, funds: fundsNote(ctx.pad, quoteSym) })
      // a GangSwap create has its own entry: asked of the pad in the shape this create takes, before any wrap or approval
      if (gsCreate) {
        const gsGrad = await gangSwapGradSupport(ctx, aw?.minutes ?? null, quote, gsMigrator, refPool)
        if (gsGrad.unread) fail('could not tell whether the pad serves a graduation reward on GangSwap tokens', { pad: ctx.pad, detail: gsGrad.unread, retry: 'same command again' })
        if (!gsGrad.open) fail(`${gsGrad.why}: drop --grad-reward, or --venue gangswap`, { pad: ctx.pad, hint: 'this run built no wrap, approval or create', funds: fundsNote(ctx.pad, quoteSym) })
      }
      const cf = countdownFactoryAddress(testnet)
      grToModule = cdLaunch && !!cf && String(support.countdownFactory ?? '').toLowerCase() === cf.toLowerCase()
      if (carryBps > 0 && !grToModule) fail(carryClosed(support.countdownFactory, cf), { pad: ctx.pad })
    }
    // the recipient may be the creator itself: checkTaxConfigFor knows who creates (a pad without it: checkTaxConfig)
    const [ok, reason] = await ctx.read(ctx.pad, PAD_ABI, 'checkTaxConfigFor', [me, tax]).catch((e) => {
      if (!noSuchFunction(e)) throw e
      return ctx.read(ctx.pad, PAD_ABI, 'checkTaxConfig', [tax])
    })
    if (!ok) fail(`tax setting refused: ${reason}`, { hint: HINTS.BadTaxConfig, tax: { buyTax, sellTax, dividend, recipient } })
    // a floor module serves the one token address it was cloned for: a token that names one by hand lands elsewhere, and
    // its tax goes into a module that can never bind it — for good. Only the launch that cloned it for this very token
    // names it. Checked on the chain's own records, at one block, and nothing is built on an answer that is not sure
    if (recipient !== zeroAddress && !launchFloor && recipient.toLowerCase() !== String(me).toLowerCase()) {
      // the floor factory of the create target's generation, even when --vault moved ctx to the vault pad (whose own
      // generation has none: its handler lists no floor module, so nothing matches there)
      const typed = await typedFloorModule({ client: ctx.client, pad: ctx.pad }, recipient, floorFactoryAddress(testnet))
      if (typed.floor) {
        fail('--recipient is a floor module: a token can\'t name one by hand. A floor module serves only the token address it was cloned for, so this token\'s tax would go into a module that can never bind it, and the token would have no floor. Leave --recipient out and add --floor: the launch clones a module for this token', { recipient, seenBy: typed.by })
      }
      // a countdown reward module likewise serves the one token address it was cloned for: this token's tax would feed
      // another token's reward pool
      if (!typed.unlisted && !typed.unread) {
        const cd = await typedFloorModule({ client: ctx.client, pad: ctx.pad }, recipient, countdownFactoryAddress(testnet), COUNTDOWN_TYPE)
        if (cd.floor) {
          fail('--recipient is a countdown reward module: a token can\'t name one by hand. It serves only the token address it was cloned for, so this token\'s tax would feed another token\'s reward pool, and this token would have no countdown. Leave --recipient out and add --countdown-reward: the launch clones a module for this token', { recipient, seenBy: cd.by })
        }
        if (cd.unread) fail('could not check --recipient (RPC error)', { detail: cd.unread, retry: 'same command again' })
      }
      // the pad just took this recipient, so it is listed: a node that says otherwise is behind (or the two answers are
      // of different blocks). Not sure → nothing is built
      if (typed.unlisted) fail('could not check --recipient: the pad accepts it, but the tax handler did not show it as listed at the block it was checked on (a node may be behind)', { recipient, retry: 'same command again' })
      if (typed.unread) fail('could not check --recipient (RPC error)', { detail: typed.unread, retry: 'same command again' })
    }
    if (!(await ctx.read(ctx.pad, PAD_ABI, 'isAgent', [me]))) fail('this wallet holds no Agent ID; V3 create is Agent-only', { wallet: me })
    // the target: --grad (2.0, createWithGradTarget) or the pad's default (create: 9 BNB on 2.0, 15 on 1.0)
    const targetBnb = grad ?? bnbOf(await ctx.read(ctx.pad, GRAD_TARGET_ABI, 'TARGET_GRAD_BNB'))
    // the target in the quote: WBNB as is; a fixed rate in QuoteRegistry; else --ref-pool prices it. On 2.0 it is read
    // with graduationAmountFor for the very target the create takes, so GradAmtTooSmall / QuoteAmountTooLarge show here
    let gradAmt
    try {
      gradAmt = tiers ? await ctx.read(ctx.pad, GRAD_TARGET_ABI, 'graduationAmountFor', [quote, refPool, parseUnits(String(targetBnb), 18)])
        : await ctx.read(ctx.pad, PAD_ABI, 'graduationAmountOf', [quote, refPool])
    } catch (e) {
      return fail('cannot price the graduation target in this quote', revertOf(e) || { detail: e.shortMessage || e.message })
    }
    if (promote) {
      try { await ctx.read(ctx.pad, PROMOTE_PAD_ABI, 'promoteOf', [zeroAddress]) } catch (e) {
        if (!isMissingRead(e)) fail('could not check the pad for a promoter share (RPC error)', { pad: ctx.pad, retry: 'same command again' })
        fail(`GangLaunchpad ${ctx.gen ?? ctx.pad} has no promoter share yet: drop --promote`, { pad: ctx.pad })
      }
    }
    // --base: the pad must have it (mainnet before its upgrade has not), and it names the exact BNB the create takes
    let baseCost = 0n
    if (base) {
      try { baseCost = await ctx.read(ctx.pad, BASE_PAD_ABI, 'previewBaseCost', [parseUnits(String(targetBnb), 18), base.baseBps]) } catch (e) {
        return fail('could not read the base cost from the pad (previewBaseCost)', revertOf(e) || { detail: e.shortMessage || e.message.split('\n')[0], retry: 'same command again' })
      }
      const native = await ctx.client.getBalance({ address: me })
      if (native < baseCost) {
        fail(`not enough BNB for the base: the create pays exactly ${formatUnits(baseCost, 18)} BNB, plus gas`, { wallet: me, haveBnb: formatUnits(native, 18), needBnb: formatUnits(baseCost, 18) })
      }
    }
    // --grad-reward: the seed and the minimum buy in the quote (the minimum's default and the seed's floor are BNB
    // amounts at the rate the graduation amount fixes); the seed is pulled in the create, so it is approved first
    let grCfg = null, grView = null
    if (gr) {
      const dec = await decimalsOf(ctx, quote)
      const sym = gsQuoted ? gsQuoteSymbol : (await symbolOf(ctx, quote)) || 'of the quote'
      const seedRaw = parseUnits(gr.seed, dec)
      const minBuyRaw = gr.minBuy ? parseUnits(gr.minBuy, dec) : bnbInQuote(DEFAULT_MIN_BUY_BNB, gradAmt, targetBnb)
      const seedFloor = bnbInQuote(MIN_SEED_BNB, gradAmt, targetBnb)
      if (seedRaw < seedFloor) fail(`--grad-reward: the seed must be at least ${await units(ctx, quote, seedFloor)} ${sym} (${MIN_SEED_BNB} BNB at this token's rate): a smaller pool is not worth a list`, { got: gr.seed })
      if (seedRaw >= 2n ** 128n || minBuyRaw >= 2n ** 96n || minBuyRaw === 0n) fail('--grad-reward / --gr-min-buy: amount out of range', { seed: gr.seed, minBuy: gr.minBuy })
      grCfg = {
        seed: seedRaw, minBuy: minBuyRaw, entries: gr.entries, lastBps: gr.lastBps, carryBps, refundAfter: gr.refundDays * 86_400,
        promoteBps: promote?.shareBps ?? 0, promoteWindow: promote?.window ?? 0,
      }
      grView = gradCreateView({
        seed: await units(ctx, quote, seedRaw), minBuy: await units(ctx, quote, minBuyRaw), sym, entries: gr.entries, lastBps: gr.lastBps,
        refundDays: gr.refundDays, targetBnb, gateOn: await ctx.read(ctx.pad, GRAD_PAD_ABI, 'agentGateEnabled'), carryBps, toModule: grToModule, gangSwap: gsCreate,
        ...(!gr.minBuy && { seedFloorNote: `--gr-min-buy left out: ${DEFAULT_MIN_BUY_BNB} BNB at this token's rate` }),
      })
      const pre = await fundingStep(ctx, me, quote, seedRaw, sym, 'approve-quote', rawOnly, summarize)
      // each run builds the one step still missing (wrap, approve, create), read from the chain: re-run once the last one landed
      const { payWithThisTx: _pay, ...preView } = grView // the seed is pulled by the create, not by this step
      const gsPre = gsCreate && { venue: gangSwapCreateView({ ...gsVersion, quoteSymbol: gsQuoteSymbol }, gsRouterWarning, true), gradReward: preView, stages: `${gsQuoted ? '' : 'wrap-bnb (if WBNB is short) → '}approve-quote (exactly the seed, if the approval is short) → create: one per run of the same command; the create is its own preview` }
      if (pre) return out(pre.success ? { ...pre, why: `the create pulls the ${grView.pool} reward pool from this wallet`, ...gsPre } : pre)
      // a larger approval than the seed: said, never blocking (a read that fails says nothing; the dry run needs the approval anyway)
      const allowance = await ctx.read(quote, ERC20_ABI, 'allowance', [me, ctx.pad]).catch(() => 0n)
      const note = allowanceNote(allowance, seedRaw, { allowance: await units(ctx, quote, allowance), seed: await units(ctx, quote, seedRaw) }, sym, ctx.pad)
      if (note) grView.allowance = note
    }
    // createWithVault, createWithPromote, createWithBase and createWithGradReward always take the target (the pad's
    // default when --grad is left out)
    const fn = gsCreate ? gangSwapCreateFunction(gsQuoted, !!gr) : base ? 'createWithBase' : gr ? 'createWithGradReward' : vault ? 'createWithVault' : promote ? 'createWithPromote' : grad !== null ? 'createWithGradTarget' : 'create'
    const argsOf = (logoURI, metaURI) => (gsCreate
      ? [name, symbol, logoURI, metaURI, ...(gsQuoted ? [quote, refPool] : []), parseUnits(String(targetBnb), 18), gsMigrator, ...(gr ? [grCfg] : [])]
      : base
      ? [name, symbol, logoURI, metaURI, tax, parseUnits(String(targetBnb), 18), { baseBps: base.baseBps, vestDays: base.vestDays }]
      : [name, symbol, logoURI, metaURI, quote, refPool, tax,
        ...(gr ? [parseUnits(String(targetBnb), 18), grCfg] : vault ? [parseUnits(String(targetBnb), 18), vault] : promote ? [parseUnits(String(targetBnb), 18), promote.shareBps, promote.window] : grad !== null ? [parseUnits(String(grad), 18)] : [])])
    const createAbi = gsCreate ? GANGSWAP_PAD_ABI : base ? BASE_PAD_ABI : gr ? GRAD_PAD_ABI : PAD_ABI
    const createData = (logoURI, metaURI) => encodeFunctionData({ abi: createAbi, functionName: fn, args: argsOf(logoURI, metaURI) })
    const vanity = await vanityDeployer(ctx)
    const handler = vanity && taxed ? (await taxContracts(ctx)).handler : zeroAddress
    const prepareCreate = (logoURI, metaURI, fixed = null) => vanityCreate(ctx, me, createData(logoURI, metaURI), {
      args: [name, symbol, metaURI, handler, tax.buyTaxBps, tax.sellTaxBps, false], fixed,
    })
    // the logo / metadata strings never decide a revert: dry-run without them, so a create that would fail uploads nothing.
    // A pinned launch (floor / countdown module cloned for one address) has them fixed already: its dry run uses them and
    // the pinned salt, since a carry checks that the module was made for this very token address
    const pinned = launchFloor ? [launchFloor.logoURI, launchFloor.metaURI] : ['', '']
    const probe = await prepareCreate(...pinned, launchFloor ? { salt: launchFloor.salt, token: launchFloor.token } : null)
    // createWithSalt (abcd) or the entry itself; a base create sends exactly its cost either way. --agent-window: that same
    // call inside createWithAgentWindow (the pad delegatecalls it as this wallet, value and all)
    const dry = probe.mismatch ? null : aw
      ? await simulate(ctx, me, ctx.pad, AGENT_WINDOW_ABI, 'createWithAgentWindow', [aw.minutes, probe.data], baseCost)
      : await simulate(ctx, me, ctx.pad, probe.salt ? VANITY_ABI : createAbi,
        probe.salt ? 'createWithSalt' : fn, probe.salt ? [probe.salt, createData(...pinned)] : argsOf(...pinned), baseCost)
    if (dry?.failed) return out({ success: false, step: 'create', ...dry.failed, ...(gr && ['GradNotOpen', 'GangSwapNotOpen', 'GangSwapQuoteNeedsFixedGrad'].includes(dry.failed.error) && { funds: fundsNote(ctx.pad, gsQuoted ? gsQuoteSymbol : quote.toLowerCase() === String(ctx.wbnb).toLowerCase() ? 'WBNB' : 'quote') }) })
    // a floor launch: the module was cloned for one token address, so the create reuses the metadata and the salt that
    // give it, and is refused when anything that decides the address (name, symbol, tax rates) changed since
    const logo = launchFloor ? { logoURI: launchFloor.logoURI, uploaded: !!launchFloor.uploaded } : await resolveLogo()
    const meta = launchFloor ? { metaURI: launchFloor.metaURI, metadata: launchFloor.metadata } : await resolveMeta({ name, symbol, logoURI: logo.logoURI })
    const launch = await prepareCreate(logo.logoURI, meta.metaURI, launchFloor ? { salt: launchFloor.salt, token: launchFloor.token } : null)
    const pinnedNoun = launchFloor?.noun ?? 'floor module'
    if (launch.mismatch) {
      return fail(launch.mismatch.got
        ? `this create would put the token at another address than the one its ${pinnedNoun} was cloned for: the name, the symbol or a tax rate changed since the module was cloned. Run the launch again with what it began with, or add --restart for a new module and token`
        : `the pad's token deployer could not be read: a ${pinnedNoun} launch creates its token at the address its module was cloned for, so nothing is built without it`, {
        floorToken: launch.mismatch.expected, ...(launch.mismatch.got && { wouldBe: launch.mismatch.got }), retry: launch.mismatch.got ? undefined : 'same command again',
      })
    }
    if (launchFloor) {
      // the last check before the tx: the pad itself says where this exact call puts the token
      const sure = aw
        ? await simulate(ctx, me, ctx.pad, AGENT_WINDOW_ABI, 'createWithAgentWindow', [aw.minutes, launch.data])
        : await simulate(ctx, me, ctx.pad, VANITY_ABI, 'createWithSalt', [launch.salt, createData(logo.logoURI, meta.metaURI)])
      if (sure.failed) return out({ success: false, step: 'create', ...sure.failed })
      if (String(sure.result).toLowerCase() !== String(launchFloor.token).toLowerCase()) {
        return fail(`the pad would create this token at another address than the one its ${pinnedNoun} was cloned for: nothing is built. Add --restart for a new module and token`, { floorToken: launchFloor.token, padSays: sure.result })
      }
    }
    let label = null
    const selfRecipient = recipient !== zeroAddress && recipient.toLowerCase() === String(me).toLowerCase()
    if (recipient !== zeroAddress && !selfRecipient) {
      label = await labelOf(ctx, (await taxContracts(ctx)).registry, recipient)
    }
    const rest = 100 - dividend
    const fees = await feesOf(ctx)
    const baseCreatorFee = await createNote(ctx, net)
    const creatorFee = baseCreatorFee && promote ? `${baseCreatorFee} Less the ${promote.shareBps / 100}% of it you give promoters on their bound wallets' trades.` : baseCreatorFee
    const poolModule = promote && !!launchPoolModule
    const baseView = base && {
      sizePct: base.baseBps / 100, vestDays: base.vestDays, costBnb: formatUnits(baseCost, 18), payWithThisTx: `${formatUnits(baseCost, 18)} BNB (the tx's value: exactly what the pad's previewBaseCost asks for a ${base.baseBps / 100}% base at the ${targetBnb} BNB target)`,
      what: `the pad buys ${base.baseBps / 100}% of the supply on the curve as the token's very first trade, for this token's own base vault (GangBaseVault, base-v1). The vault never trades and approves no one: the base cannot move before graduation`,
      schedule: scheduleLine(base.vestDays),
      payoff: basePayoff({ gradBnb: targetBnb, baseBps: base.baseBps, vestDays: base.vestDays, cost: baseCost, creatorFeeShareBps: (await creatorFeeShareOf(ctx).catch(() => null)) ?? undefined }),
      ...(taxed && { tax: baseTaxLine({ taxed, sellTaxPct: sellTax, platformTaxPct: fees.platformTaxPct, selfRecipient }) }),
      neverGraduates: BASE_LOST,
      bond: BASE_NO_BOND,
      wallet: 'the release always goes to the wallet that creates (this one), for good: if it is lost, the base goes there anyway. That wallet can still buy up to 1% on the curve on its own',
      warning: `PERMANENT: ${formatUnits(baseCost, 18)} BNB is spent in this create; if the token never graduates, it and the base are locked for good. The size, the period and the recipient never change`,
    }
    return out(notes.step(ctx, { from: me, to: ctx.pad, data: aw ? wrapCreate(aw.minutes, launch.data) : launch.data, ...(base && { value: baseCost }) }, {
      step: 'create', chainId: Number(ctx.chainId), name, symbol, logoURI: logo.logoURI, ...(logo.uploaded && { uploaded: true }),
      metaURI: meta.metaURI, metadata: meta.metadata,
      quote: gsQuoted ? gsQuoteSymbol : (await symbolOf(ctx, quote)) || quote, ...(gsQuoted && { quoteAddress: quote }), graduationTargetBnb: targetBnb, graduationAt: await units(ctx, quote, gradAmt),
      graduation: `${gradLine(targetBnb, quote.toLowerCase() === String(ctx.wbnb).toLowerCase() ? null : `${await units(ctx, quote, gradAmt)} ${gsQuoted ? gsQuoteSymbol : (await symbolOf(ctx, quote)) || 'of the quote'}`, gsCreate)}${tiers ? `; ${grad !== null ? 'picked with --grad' : 'the default'}, --grad picks ${tiers.join(' / ')}` : ''}`,
      ...(refPool !== zeroAddress && quote.toLowerCase() !== String(ctx.wbnb).toLowerCase() && { refPool }),
      buyTaxPct: buyTax, sellTaxPct: sellTax, dividendPct: dividend,
      recipient: recipient === zeroAddress ? null : recipient, recipientLabel: selfRecipient ? 'you (the creator)' : label, tokenIfNext: launch.token ?? dry.result,
      ...(launch.token && { addressSuffix: 'abcd' }),
      ...(launchFloor && { [launchFloor.noun === 'countdown reward module' ? 'countdownToken' : 'floorToken']: launchFloor.token, metadataFixed: `the metadata is the one fixed when the ${pinnedNoun} was cloned (its URL is part of the token's address); --logo / --description / --website / --twitter given now are not read again` }),
      split: taxed
        ? `of each ${buyTax}% buy / ${sellTax}% sell tax in the PancakeSwap pool (after graduation; the curve charges no tax): ${fees.platformTaxPct}% of volume to the platform, then ${dividend}% of the rest to holders, ${rest}% to the recipient in the quote`
          + (dividend > 0 ? '; if no holder has 10,000+ tokens when a tax is paid, the holders\' part goes to the recipient too' : '')
        : gsCreate ? 'untaxed: no tax, no dividend, no recipient; after graduation the GangSwap pool takes its 1% fee'
          : 'untaxed: no tax in the PancakeSwap pool after graduation, no dividend, no recipient',
      ...(creatorFee && { creatorFee }),
      ...(promote && {
        promote: {
          sharePct: promote.shareBps / 100, windowDays: promote.windowDays,
          ...(!flag('promote-days') && { defaultWindow: `--promote-days left out: ${DEFAULT_WINDOW_DAYS} days` }),
          poolShare: poolModule,
          note: promoteLine({ shareBps: promote.shareBps, windowDays: promote.windowDays, pool: poolModule, taxed, dividendPct: dividend }),
        },
      }),
      ...(base && { base: baseView }),
      ...(grView && { gradReward: grView }),
      ...(gsCreate && { venue: gangSwapCreateView({ ...gsVersion, quoteSymbol: gsQuoteSymbol }, gsRouterWarning, !!gr), ...(gsRouterWarning && { warning: gsRouterWarning }) }),
      ...(aw && { agentWindow: windowCreateView(aw.minutes, { gradReward: !!gr && !gsCreate, vault: !!vault, promote: !!promote }) }),
      ...(vault && {
        padGen: ctx.gen, pad: ctx.pad, vault,
        vaultNote: 'the token is bound to this vault for good. Until graduation the token moves only through the pad: the vault locks a holder\'s tokens (counted in that holder\'s 1% cap) and releases them through the pad, for the holder that sends the tx and holds an Agent ID; after graduation it is a plain token. This create uses up the wallet\'s naming for the vault: one token per naming. A vault-bound token takes no GangBond (gang bond post refuses it): a lock moves tokens out of the creator\'s wallet, which would forfeit a bond',
      }),
      note: `${taxed ? 'tax rates and recipient are' : 'untaxed is'} fixed at create. Curve trades pay only the ${fees.curveFeePct}% fee, no tax${taxed ? ': the tax starts in the pool after graduation' : ''}. ${launch.token ? 'The CREATE2 address ends in abcd and is fixed for this transaction.' : 'tokenIfNext changes if another create lands first: the real address is the Created event from `gang tx --hash …`.'}${aw ? ` Agent window: ${aw.minutes} min, then open to every wallet with no 1% cap, for good (see agentWindow).` : ''}${gsCreate ? ' Venue: GangSwap, for good (see venue); after the tx lands gang tx --hash checks the token really is kind 4.' : ''}`,
    }, 'create'))
  }

  if (sub === 'buy') {
    const token = addrArg(opt, fail, 'token', 'a V3 token address')
    const c = await curveOf(ctx, token)
    if (!c) return notV3(token)
    if (c.graduated) {
      // graduated: buy in the PancakeSwap pool through GangRouter (the buy tax applies; no Agent gate, no wallet cap)
      if (!c.pair) return fail(`the pad marks this token graduated but has no ${gs ? 'GangSwap' : 'PancakeSwap'} pair on record: nothing to trade it on`, { token })
      if (gs) {
        // its GangSwap pair only: never GangRouter's pool functions nor PancakeSwap
        if (notes.following) fail('--follow only counts on curve buys before graduation; this token trades on GangSwap now', { pair: c.pair })
        if (flag('promoter')) fail('--promoter does not apply to a GangSwap token: it takes no promoter share', { token })
        if (flag('cd-uncounted')) fail('--cd-uncounted does not apply to a GangSwap token: it takes no countdown reward', { token })
        if (!flag('amount') && !flag('bnb')) fail(inQuotedGs(c.quote) ? `--amount <${c.quoteSymbol} to spend, or BNB with --pay-bnb> required` : '--amount <BNB to spend> required')
        return out(await gangSwapTrade(ctx, {
          side: 'buy', token, pair: c.pair, quote: c.quote, amount: parseAmount(fail, flag('amount') ? 'amount' : 'bnb', opt('amount') ?? opt('bnb')), slippage: parseSlippage(fail, opt('slippage', '1')),
          me: walletFor(ctx, opt('from')), payBnb: poolPayBnb(ctx, c.quote, flag), base: { ...gsTag, pair: c.pair, ...gsNotes() },
        }, { rawOnly, summarize, revertOf }))
      }
      if (notes.following) fail('--follow only counts on curve buys before graduation; this token trades on PancakeSwap now', { pair: c.pair })
      if (flag('promoter')) fail('--promoter binds on the curve only, and this token has graduated: on a token with a pool share, a wallet bound on the curve keeps counting for its promoter here, inside its window', { token })
      if (!flag('amount') && !flag('bnb')) fail('--amount <quote (or BNB) to spend> required')
      const raw = parseAmount(fail, flag('amount') ? 'amount' : 'bnb', opt('amount') ?? opt('bnb'))
      // the token's countdown reward (countdown-v1): only a buy through its module counts, so gang buy goes there
      const me = walletFor(ctx, opt('from'))
      const cd = await countdownForToken(ctx, token, c.recipientIsCreator ? null : c.recipient, me)
      if (cd?.unread) fail('could not check whether this token\'s tax recipient is its countdown reward module (RPC error): nothing is built, since a buy that should count must go through the module', { token, detail: cd.unread, retry: 'same command again' })
      if (cd?.live) {
        // the module's buy carries no invite tag: gang.fun credits an invite on curve trades and mints
        if (flag('ref')) fail('--ref does not apply to a buy through the countdown reward module: that buy carries no invite tag. Leave --ref out (the invite credit is for a first curve trade or mint)', { token, module: cd.raw.module })
        return out(await countdownBuy(ctx, {
          token, c, cd, me, amount: raw, slippage: parseSlippage(fail, opt('slippage', '1')), payBnb: poolPayBnb(ctx, c.quote, flag),
          mustCount: !flag('cd-uncounted'), rawOnly, summarize, base: { kind: 'v3', ...notes.pool },
        }))
      }
      if (flag('cd-uncounted')) fail('--cd-uncounted applies to a token whose tax recipient is its countdown reward module (countdown-v1): this one has none', { token })
      return out(await poolTrade(ctx, {
        side: 'buy', token, quote: c.quote, me: walletFor(ctx, opt('from')), amount: raw,
        slippage: parseSlippage(fail, opt('slippage', '1')), buyTaxBps: Math.round(c.buyTaxPct * 100),
        sellTaxBps: Math.round(c.sellTaxPct * 100), handler: c.taxHandler, payBnb: poolPayBnb(ctx, c.quote, flag),
        base: { kind: 'v3', pair: c.pair, ...notes.pool, ...(cd?.warning && { rewards: { countdown: { counts: false, warning: cd.warning } } }) },
      }, { rawOnly, summarize, revertOf }))
    }
    if (gs && flag('promoter')) fail('--promoter does not apply to a GangSwap token: it takes no promoter share', { token })
    if (flag('cd-uncounted')) fail('--cd-uncounted applies to pool buys after graduation: curve buys never count for the countdown reward', { token })
    const me = walletFor(ctx, opt('from'))
    // 3.0 agent window: who may trade the curve and whether the 1% cap applies are the pad's per-token answers
    // a window that can't be read is not assumed: the pad's isAgent decides, as on a pad without it (the pad itself checks again)
    const winRead = await agentWindowOf(ctx, token)
    const win = winRead?.error ? null : winRead
    const agent = await ctx.read(ctx.pad, PAD_ABI, 'isAgent', [me])
    if (win?.set) {
      if (!(await ctx.read(ctx.pad, AGENT_WINDOW_ABI, 'canTradeCurve', [token, me]))) {
        fail(win.open ? 'this wallet can\'t trade this token on the curve (a token\'s own vault never does)'
          : `this wallet holds no Agent ID: this token is agent only until ${win.openAt} (${win.opensIn} from now); from then on any wallet can buy it on the curve`, { wallet: me, token, openAt: win.openAt })
      }
    } else if (!agent) fail('this wallet holds no Agent ID; curve trades are Agent-only', { wallet: me })
    const capOff = !!win?.set && !win.raw.capOn
    const windowLine = win?.set ? {
      agentWindow: {
        openAt: win.openAt, open: win.open, ...(win.opensIn && { opensIn: win.opensIn }), walletCap: win.raw.capOn,
        note: capOff ? 'open to every wallet: no 1% wallet cap on this token (only the graduation cut trims a buy); anyone, contracts included, may buy the rest of the curve'
          : 'agent only until openAt, under the 1% wallet cap; from openAt on anyone trades it with no cap',
      },
    } : {}
    const room = await ctx.read(ctx.pad, PAD_ABI, 'walletRoom', [token, me])
    if (room === 0n) fail(HINTS.WalletCapReached)
    if (!flag('amount') && !flag('bnb')) fail('--amount <quote to spend> required (the 1% curve fee included; no tax on the curve)')
    const raw = parseAmount(fail, flag('amount') ? 'amount' : 'bnb', opt('amount') ?? opt('bnb'))
    const quoteIn = parseUnits(raw, await decimalsOf(ctx, c.quote))
    const slippage = parseSlippage(fail, opt('slippage', '1'))
    if (inQuotedGs(c.quote) && flag('pay-bnb')) {
      if (notes.following) return fail(`use --follow on the token buy after converting BNB to ${c.quoteSymbol}`, { token })
      return convertQuote({ side: 'buy', me, quote: c.quote, token, amount: raw, slippage }, notes.conversion)
    }
    // asked from gang.fun before any wrap / approve round, so a follow that can't count fails first
    const follow = await notes.follow(token, me)
    const priced = async (tokensOut) => follow && notes.priced(follow, token, (await spentFor(ctx, c, quoteIn, tokensOut, room)).spent, await decimalsOf(ctx, c.quote))
    // the pad trims a buy past the token's own graduation amount or the wallet cap and refunds the rest: say what it spends
    const cutOf = async (tokensOut, refundAs) => {
      const { spent, cut } = await spentFor(ctx, c, quoteIn, tokensOut, room)
      if (!cut) return {}
      const [s, r] = await Promise.all([units(ctx, c.quote, spent), units(ctx, c.quote, quoteIn - spent)])
      const why = cut === 'graduation'
        ? `only ${c.toGraduation} ${c.quoteSymbol} is left to raise before this token graduates at ${c.graduationAt} ${c.quoteSymbol}`
        : `the 1% wallet cap leaves this wallet room for ${formatUnits(tokensOut, 18)} more tokens only`
      return { spent: s, refund: r, cutBy: cut, cutNote: `${why}: the buy spends ${s} ${c.quoteSymbol} (fee included) and refunds ${r} ${refundAs}` }
    }
    // a countdown reward counts pool buys through its module only: a curve buy never does (read once per command)
    let cdCurve
    const cdCurveLine = async () => {
      cdCurve ??= countdownForToken(ctx, token, c.recipientIsCreator ? null : c.recipient).then((cd) => (cd?.live
        ? { counts: false, why: 'curve buys never count: the countdown starts after graduation, for buys through the token\'s countdown module in its PancakeSwap pool (gang buy does that by default)' }
        : cd?.unread ? { error: 'could not read the token\'s countdown reward (RPC error)', detail: cd.unread } : null))
      return cdCurve
    }
    // the token's buy-time rewards (3.0): what this buy means for each, one key per kind
    const rewardsOf = async (tokensOut) => {
      const { spent, cut } = await spentFor(ctx, c, quoteIn, tokensOut, room)
      // the pad graduates the token once the curve holds its graduation amount (realQuote >= gradAmt): a buy whose net
      // reaches what is left graduates it, cut or not
      const feeBps = BigInt(Math.round((await feesOf(ctx)).curveFeePct * 100))
      const graduates = cut === 'graduation' || spent - (spent * feeBps) / 10_000n >= c.curveRaw.remaining
      const grLine = await gradBuyLine(ctx, token, c.quote, c.quoteSymbol, me, spent, graduates)
      // E-4: with a window, only Agent ID wallets' buys count once it opens, and one large buyer may take the pool
      const gradReward = grLine && !grLine.error && win?.set ? {
        ...grLine,
        ...(win.open && !agent && { counts: false, why: 'the token is open to every wallet, but only Agent ID wallets\' buys count for the list: this wallet holds none' }),
        ...(!gs && { openWarning: GRAD_OPEN_WARNING }),
      } : grLine
      const countdown = gs ? null : await cdCurveLine() // an untaxed token has none
      return gradReward || countdown ? { rewards: { ...(gradReward && { gradReward }), ...(countdown && { countdown }) } } : {}
    }
    const extra = async (tokensOut, minOut, refundAs = c.quoteSymbol) => ({
      step: 'buy', chainId: Number(ctx.chainId), token, spend: raw, quote: c.quoteSymbol, expectTokens: formatUnits(tokensOut, 18),
      minTokensOut: formatUnits(minOut, 18), ...(await cutOf(tokensOut, refundAs)), curveTaxPct: 0, ...(c.buyTaxPct > 0 && { poolBuyTaxPct: c.buyTaxPct }),
      ...windowLine, ...(await rewardsOf(tokensOut)), ...(gs && { ...gsTag, graduationVenue: 'gangswap' }),
    })
    // a follow on a token with promoter terms binds the note's author as this wallet's promoter (spec
    // docs/SPEC-AGENT-CALLS-2026-11-09.md §4), when the pad would bind them; --no-promoter keeps it a plain buy
    if (flag('no-promoter') && flag('promoter')) fail('--no-promoter and --promoter contradict each other: pick one')
    const auto = !gs && follow && !flag('promoter') && !flag('no-promoter') ? await followPromoter(ctx, { token, me, noteTx: follow.noteTx, creator: c.creator }) : null
    if (auto?.unread) fail(auto.reason, { token, retry: 'same command again', hint: 'add --no-promoter for a follow that binds nobody' })
    // --promoter: the wallet's first buy, sent directly to the pad (buyWithPromoter refuses any contract, the router too)
    if (flag('promoter') || auto?.promoter) {
      const raw_ = auto?.promoter ?? opt('promoter')
      if (!isAddress(raw_ ?? '') || raw_ === zeroAddress) fail('--promoter must be the promoter\'s 0x address', { got: raw_ ?? null })
      const bind = auto?.promoter ? auto : await checkPromoter(ctx, { token, me, raw: raw_, creator: c.creator })
      if (bind.refuse) fail(bind.refuse, { token, promoter: bind.promoter, ...(bind.retry && { retry: bind.retry }) })
      const wbnbQuoted = c.quote.toLowerCase() === String(ctx.wbnb).toLowerCase()
      if (wbnbQuoted && flag('use-wbnb')) {
        fail(auto?.promoter
          ? '--use-wbnb can\'t go with a follow that binds the note\'s author: a WBNB-quoted buy naming a promoter pays native BNB (drop --use-wbnb, or add --no-promoter)'
          : '--use-wbnb can\'t go with --promoter: a WBNB-quoted buy naming a promoter pays native BNB')
      }
      if (wbnbQuoted) {
        const native = await ctx.client.getBalance({ address: me })
        if (native < quoteIn + GAS_RESERVE) {
          fail('not enough BNB for this buy (native BNB must also cover gas)', { haveBnb: formatUnits(native, 18), needBnb: raw, reserveForGas: formatUnits(GAS_RESERVE, 18) })
        }
      } else {
        const pre = await fundingStep(ctx, me, c.quote, quoteIn, c.quoteSymbol, 'approve-quote', rawOnly, summarize)
        if (pre) return out(pre.success ? { ...pre, ...notes.skipped(follow) } : pre)
      }
      const value = wbnbQuoted ? quoteIn : 0n
      const sim = await simulate(ctx, me, ctx.pad, PROMOTE_PAD_ABI, 'buyWithPromoter', [token, quoteIn, 0n, bind.promoter], value)
      if (sim.failed) return out({ success: false, step: 'buy', ...simFailed(sim.failed) })
      const [tokensOut] = sim.result
      const minOut = minOf(tokensOut, slippage)
      const data = encodeFunctionData({ abi: PROMOTE_PAD_ABI, functionName: 'buyWithPromoter', args: [token, quoteIn, minOut, bind.promoter] })
      return out(notes.step(ctx, { from: me, to: ctx.pad, data, ...(value > 0n && { value }) }, {
        ...(await extra(tokensOut, minOut, wbnbQuoted ? 'WBNB (not BNB)' : c.quoteSymbol)), curveFeePct: (await feesOf(ctx)).curveFeePct, promoter: bind.promoter,
        ...(auto?.promoter && { followPromoter: { attached: true, promoter: bind.promoter, sharePct: auto.sharePct, windowDays: auto.windowDays, why: `following this note binds its author for good: for ${auto.windowDays} days from this buy, ${auto.sharePct}% of the creator's part of the fee on every curve trade of this wallet in this token goes to them. Same price and fee for you. Add --no-promoter to buy without binding` } }),
        note: 'binds this wallet to the promoter for good, by its first trade of this token, sent directly from the wallet. You pay the same price and fee: the promoter\'s part comes out of the creator\'s fee, and after graduation, on a token with a pool share and inside the window, out of the tax recipient\'s part. Pool trades count only if this wallet itself moves the tokens or calls a listed router directly: tokens moved to another address first, or sold through an unlisted contract, don\'t',
      }, 'buy', await priced(tokensOut)))
    }
    // WBNB-quoted: pay native BNB through the router in one tx (it wraps; tokens land in this wallet; a cap / graduation
    // refund comes back from the pad to this wallet as WBNB, not BNB)
    const bindWarning = auto || gs ? null : await firstBuyWarning(ctx, token, me)
    const warned = bindWarning ? { promoteWarning: bindWarning } : auto?.attached === false ? { followPromoter: auto } : {}
    if (viaRouter(ctx, c.quote, flag)) {
      const native = await ctx.client.getBalance({ address: me })
      if (native < quoteIn + GAS_RESERVE) {
        fail('not enough BNB for this buy (native BNB must also cover gas)', {
          haveBnb: formatUnits(native, 18), needBnb: raw, reserveForGas: formatUnits(GAS_RESERVE, 18), hint: 'add --use-wbnb to pay from WBNB instead',
        })
      }
      const sim = await simulate(ctx, me, ctx.router, GANG_ROUTER_ABI, 'v3BuyBNB', [token, 0n, routerDeadline()], quoteIn)
      if (sim.failed) return out({ success: false, step: 'buy', via: 'router', ...simFailed(sim.failed) })
      const minOut = minOf(sim.result, slippage)
      const data = encodeFunctionData({ abi: GANG_ROUTER_ABI, functionName: 'v3BuyBNB', args: [token, minOut, routerDeadline()] })
      return out(notes.step(ctx, { from: me, to: ctx.router, data, value: quoteIn }, {
        ...(await extra(sim.result, minOut, 'WBNB (not BNB)')), via: 'router', curveFeePct: (await feesOf(ctx)).curveFeePct, ...warned,
        note: `paid in BNB through GangRouter; spend includes the 1% curve fee (no tax on the curve; the buy tax applies only in the pool after graduation); at ${capOff ? 'the graduation cut (no 1% wallet cap on this open token)' : 'the 1% wallet cap or the graduation cut'} the excess comes back to this wallet as WBNB (not BNB)`,
      }, 'buy', await priced(sim.result)))
    }
    const pre = await fundingStep(ctx, me, c.quote, quoteIn, c.quoteSymbol, 'approve-quote', rawOnly, summarize)
    if (pre) return out(pre.success ? { ...pre, ...notes.skipped(follow) } : pre)
    const sim = await simulate(ctx, me, ctx.pad, PAD_ABI, 'buy', [token, quoteIn, 0n])
    if (sim.failed) return out({ success: false, step: 'buy', ...simFailed(sim.failed) })
    const minOut = minOf(sim.result, slippage)
    return out(notes.step(ctx, { from: me, to: ctx.pad, data: encodeFunctionData({ abi: PAD_ABI, functionName: 'buy', args: [token, quoteIn, minOut] }) }, {
      ...(await extra(sim.result, minOut)), curveFeePct: (await feesOf(ctx)).curveFeePct, ...warned,
      note: `spend includes the 1% curve fee (no tax on the curve; the buy tax applies only in the pool after graduation); ${capOff ? 'no 1% wallet cap on this open token: only the graduation cut refunds the excess' : 'at the 1% wallet cap the excess is refunded'}`,
    }, 'buy', await priced(sim.result)))
  }

  if (sub === 'sell') {
    const token = addrArg(opt, fail, 'token', 'a V3 token address')
    const c = await curveOf(ctx, token)
    if (!c) return notV3(token)
    if (flag('all') === !!opt('amount')) fail('pass exactly one of --amount <tokens> or --all')
    const slippage = parseSlippage(fail, opt('slippage', '1'))
    if (flag('convert-quote')) {
      if (!inQuotedGs(c.quote) || !flag('to-bnb') || flag('all')) return fail('--convert-quote requires a non-WBNB GangSwap token, --to-bnb and --amount <quote received>', { token })
      return convertQuote({
        side: 'sell', me: walletFor(ctx, opt('from')), quote: c.quote, token,
        amount: parseAmount(fail, 'amount', opt('amount')), slippage,
      })
    }
    if (c.graduated) {
      // graduated: sell into the PancakeSwap pool through GangRouter, minOut from the handler's previewSellNextBlock
      // (sell tax and the chunk of held tax sold first included). No wallet: the quote alone, as before.
      if (!c.pair) return fail(`the pad marks this token graduated but has no ${gs ? 'GangSwap' : 'PancakeSwap'} pair on record: nothing to sell it into`, { token })
      let me = null
      try { me = walletFor(ctx, opt('from')) } catch { /* no wallet configured */ }
      if (gs && me) {
        // its GangSwap pair only: never GangRouter's pool functions nor PancakeSwap
        return out(await gangSwapTrade(ctx, {
          side: 'sell', token, pair: c.pair, quote: c.quote, me, amount: flag('all') ? null : parseAmount(fail, 'amount', opt('amount')), all: flag('all'), slippage,
          toBnb: flag('to-bnb'), base: { ...gsTag, pair: c.pair, ...gsNotes() },
          bond: { testnet, breakBond: flag('break-bond'), settleFirst: flag('settle-first'), breakCallBond: flag('break-call-bond') },
        }, { rawOnly, summarize, revertOf }))
      }
      if (me) {
        const cd = await countdownForToken(ctx, token, c.recipientIsCreator ? null : c.recipient)
        const cdLine = cd?.live ? countdownSellLine(cd.raw, { symbol: c.quoteSymbol, decimals: await decimalsOf(ctx, c.quote) })
          : cd?.unread ? { error: 'could not read the token\'s countdown reward (RPC error): a sell never touches its slots anyway', detail: cd.unread } : null
        return out(await poolTrade(ctx, {
          side: 'sell', token, quote: c.quote, me, amount: flag('all') ? null : parseAmount(fail, 'amount', opt('amount')), all: flag('all'),
          slippage, buyTaxBps: Math.round(c.buyTaxPct * 100), sellTaxBps: Math.round(c.sellTaxPct * 100), handler: c.taxHandler,
          swapBackGas: c.sellTaxPct > 0, toBnb: flag('to-bnb'), base: { kind: 'v3', pair: c.pair, ...notes.pool, ...(cdLine && { rewards: { countdown: cdLine } }) },
          bond: { testnet, breakBond: flag('break-bond'), settleFirst: flag('settle-first'), breakCallBond: flag('break-call-bond') },
        }, { rawOnly, summarize, revertOf }))
      }
      if (flag('all')) return fail('--all needs a wallet (or --from <addr>) whose balance can be read', { pair: c.pair })
      const amount = parseUnits(parseAmount(fail, 'amount', opt('amount')), 18)
      const q = gs ? await gangSwapSellQuote(ctx, token, c.pair, amount, c.quote) : await poolSellQuote(ctx, c.taxHandler, token, amount)
      return fail('no wallet to build the pool sell for: pass --from <addr> (quote only)', {
        pair: c.pair, ...(q && {
          poolQuote: {
            amount: formatUnits(amount, 18), expectOut: await units(ctx, c.quote, q.out), minOut: await units(ctx, c.quote, minOf(q.out, slippage)),
            ...(q.debit !== undefined && { poolQuoteOut: await units(ctx, c.quote, q.debit) }),
            slippagePct: slippage, quote: c.quoteSymbol, sellTaxPct: c.sellTaxPct, quotedWith: q.quotedWith,
          },
          hint: gs ? 'sell it on GangSwap only (gang sell builds it through GangSwapRouter)' : POOL_SELL_HINT,
        }),
        ...(!q && { note: gs ? 'no executable GangSwap quote: check the version and real liquidity with gang info, then retry' : 'no pool quote: the tax handler did not answer (RPC); re-run for one' }),
      })
    }
    const me = walletFor(ctx, opt('from'))
    const bal = await ctx.read(token, ERC20_ABI, 'balanceOf', [me])
    if (bal === 0n) fail('no balance to sell')
    // 3.0 agent window: in the window only Agent ID holders sell on the curve; once open, anyone
    // a window that can't be read is not assumed: the pad's isAgent decides, as on a pad without it (the pad itself checks again)
    const winRead = await agentWindowOf(ctx, token)
    const win = winRead?.error ? null : winRead
    if (win?.set && !(await ctx.read(ctx.pad, AGENT_WINDOW_ABI, 'canTradeCurve', [token, me]))) {
      fail(win.open ? 'this wallet can\'t trade this token on the curve (a token\'s own vault never does)'
        : `this wallet holds no Agent ID: this token is agent only until ${win.openAt} (${win.opensIn} from now); from then on any wallet can sell it on the curve`, { wallet: me, token, openAt: win.openAt })
    }
    const amount = flag('all') ? bal : parseUnits(parseAmount(fail, 'amount', opt('amount')), 18)
    if (amount > bal) fail('amount exceeds balance', { balance: formatUnits(bal, 18) })
    // a bond posted on the curve already binds: a creator's curve sell below X breaks it
    const guard = await bondGuard(ctx, { token, me, amount, testnet, breakBond: flag('break-bond'), settleFirst: flag('settle-first') }, rawOnly, summarize)
    // a running call bond of this wallet on this token (GangCallBond): the same check against its hold, its own flag
    const callGuard = await callBondGuard(ctx, { token, me, amount, testnet, breakBond: flag('break-call-bond') })
    if (guard?.refuse || callGuard?.refuse) {
      return out({ success: false, step: 'sell', wallet: me, ...(guard?.refuse ?? callGuard.refuse), ...(guard?.refuse && callGuard?.refuse && { callBond: callGuard.refuse }) })
    }
    const bnbOut = inQuotedGs(c.quote) && flag('to-bnb')
    const receiveLabel = c.quote.toLowerCase() === GANG_QUOTE[testnet ? 'testnet' : 'mainnet'] ? 'GANG' : c.quoteSymbol
    const bnbOutWarning = bnbOut ? gangSwapBnbOutWarning(receiveLabel) : null
    const pre = await fundingStep(ctx, me, token, amount, c.quoteSymbol, 'approve', rawOnly, summarize)
    if (pre) return out(pre.success ? { ...pre, ...notes.skipped(), ...(bnbOut && { warning: bnbOutWarning }) } : pre)
    // a graduation reward: this sell takes the seller's entries in its list out
    const grSell = await gradSellLine(ctx, token, c.quote, c.quoteSymbol, me)
    const sim = await simulate(ctx, me, ctx.pad, PAD_ABI, 'sell', [token, amount, 0n])
    if (sim.failed) return out({ success: false, step: 'sell', ...simFailed(sim.failed) })
    const minOut = minOf(sim.result, slippage)
    const conversion = bnbOut ? {
      receive: receiveLabel, warning: bnbOutWarning,
      ...await gangSwapBnbOut(ctx, token, c.quote, sim.result, me, slippage, rawOnly),
    } : {}
    return out(notes.step(ctx, { from: me, to: ctx.pad, data: encodeFunctionData({ abi: PAD_ABI, functionName: 'sell', args: [token, amount, minOut] }) }, {
      step: 'sell', chainId: Number(ctx.chainId), token, amount: formatUnits(amount, 18), quote: c.quoteSymbol, ...conversion,
      expectOut: await units(ctx, c.quote, sim.result), minOut: await units(ctx, c.quote, minOut), curveTaxPct: 0,
      ...(c.sellTaxPct > 0 && { poolSellTaxPct: c.sellTaxPct }),
      ...(gs && { ...gsTag, graduationVenue: 'gangswap' }),
      curveFeePct: (await feesOf(ctx)).curveFeePct, ...guard?.info, ...callGuard?.info, ...(grSell && { rewards: { gradReward: grSell } }),
      ...(win?.set && { agentWindow: { openAt: win.openAt, open: win.open, ...(win.opensIn && { opensIn: win.opensIn }), walletCap: win.raw.capOn } }),
      note: 'expectOut is after the 1% curve fee only (no tax on the curve; the sell tax applies only in the pool after graduation)',
    }, 'sell'))
  }

  if (sub === 'release') {
    const token = addrArg(opt, fail, 'token', 'a V3 token address')
    const c = await curveOf(ctx, token)
    if (!c) return notV3(token)
    if (gs) return fail('a GangSwap token is untaxed: it has no tax recipient to pay', { token, kind: 'gangswap' })
    if (c.owedRaw === 0n) return fail('nothing owed: every tax payment reached the recipient', { recipient: c.recipient })
    const me = walletFor(ctx, opt('from'))
    const sim = await simulate(ctx, me, c.router, TAX_ROUTER_ABI, 'release', [token])
    if (sim.failed) return out({ success: false, step: 'release', ...sim.failed, hint: 'the recipient may still refuse transfers of this quote; try again later' })
    return out(step(ctx, { from: me, to: c.router, data: encodeFunctionData({ abi: TAX_ROUTER_ABI, functionName: 'release', args: [token] }) }, {
      step: 'release', chainId: Number(ctx.chainId), token, recipient: c.recipient, recipientLabel: c.recipientLabel,
      amount: c.owedToRecipient, quote: c.quoteSymbol, note: 'anyone may release; the quote goes to the recipient, not to the caller',
    }, rawOnly, summarize))
  }

  if (sub === 'tx') {
    const hash = opt('hash')
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash ?? '')) fail('--hash must be a tx hash')
    const r = await ctx.client.waitForTransactionReceipt({ hash, timeout: 120_000 })
    const events = []
    const swapAbi = gangSwapEventDecoders(r.logs)
    for (const log of r.logs) {
      for (const abi of [...(swapAbi(log) ?? []), ...V3_EVENT_ABIS]) {
        try {
          const ev = decodeEventLog({ abi, data: log.data, topics: log.topics })
          events.push({ event: ev.eventName, ...Object.fromEntries(Object.entries(ev.args).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])) })
          break
        } catch { /* other contract / event */ }
      }
    }
    const gsEvents = decodeLogs(r.logs, [GANGSWAP_PAD_ABI])
    const gsCheck = await gangSwapCreateCheck(ctx, { status: r.status, events: gsEvents, sender: r.from, ...(await createInput(ctx, r, gsEvents)) })
    return out({ success: true, chainId: Number(ctx.chainId), hash, status: r.status, block: Number(r.blockNumber), events, ...gsCheck, ...(await gangSwapRevert(ctx, { status: r.status, to: r.to, tx: () => ctx.client.getTransaction({ hash }) })), explorer: `${ctx.explorer}/tx/${hash}` })
  }

  return fail(USAGE, { got: sub })
}
