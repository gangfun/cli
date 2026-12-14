import { encodeFunctionData, decodeErrorResult, decodeFunctionData, decodeFunctionResult, formatUnits, keccak256, isAddress, parseAbi, parseUnits, toEventSelector, toFunctionSelector, zeroAddress } from 'viem'
import { GAS_RESERVE, isMissingFunction, revertOf as revertIn, roomyGas, routerDeadline, step } from './steps.js'
import { fundingOf, minOf, pancakeQuote, PoolError, poolTrade, rawTx } from './pool.js'
import { gangGens, GANG_QUOTE, GANGSWAP_KIND, PAD3_GEN, padNets } from './gangpad.js'
import { missingRead } from './base.js'
import { bondGuard } from './bond.js'
import { callBondGuard } from './callbond.js'
import { VANITY_ABI, vanityDeployer } from './vanity.js'
import { AGENT_WINDOW_ABI, wrapCreate } from './agentwindow.js'

/**
 * GangSwap is an optional graduation venue for an untaxed GangLaunchpad 3.0 curve token (kind 4).
 * The venue and quote are fixed at create, and the pair uses the same quote. The pair has the V2 interface, but getReserves() are
 * EFFECTIVE reserves (real quote + a fixed virtual reserve): prices come from them, while realQuoteReserve() is what can
 * be paid out. Fee and quote rules follow the token's own version.
 *
 * After graduation, trades of the token use its GangSwapRouter. A separate BNB/GANG conversion uses PancakeSwap.
 *
 * A GangSwap version has a GangSwapMigrator with its own factory, boost, fees and router.
 * The pad's gangSwapMigrator() is only the version NEW tokens get (the owner's to change, 0 = closed); a token keeps the
 * one of its create forever, gangSwapMigratorOf(token). Everything about an existing token starts from the latter.
 *
 * Addresses: the token's migrator names the factory and the boost; the factory names the fees contract. The router is
 * named by nothing on chain: the versions are pinned per network below (or GANG_SWAP_ROUTER / GANG_TESTNET_SWAP_ROUTER
 * names one, for development), the one whose factory() is the token's own is used, and it is identified by its code before
 * every trade (checkRouter): what it says about itself (factory(), WETH()) proves nothing on its own.
 */

const ROUTER_ENV = { mainnet: 'GANG_SWAP_ROUTER', testnet: 'GANG_TESTNET_SWAP_ROUTER' }
/**
 * Router fingerprints: keccak256 of the runtime code with both immutables zero, as the
 * compiler's artifact has it (deployedBytecode), and which immutable each PUSH32 operand is, in code order (F = factory,
 * W = WETH). The order matters: zeroing alone would take a router with the two swapped at some operands.
 * Recompute after any change to gangswap/ (the code's own metadata hash is part of it, so build with the committed
 * foundry.toml and remappings.txt from a clean copy):
 *   git archive <commit> gangswap | tar -x -C <dir>; ln -s <repo>/lib <dir>/lib; cd <dir>/gangswap; forge build
 *   cast keccak $(jq -r .deployedBytecode.object out/<Router>.sol/<Router>.json)
 * and for the order, sort the offsets of .deployedBytecode.immutableReferences (factory is declared before WETH).
 */
export const GANGSWAP_ROUTER_CODE_HASH = '0x07886a19fc51c00596b5f1a703c66903ee86222faf200b6a86adfbee9e4f005d'
export const GANGSWAP_ROUTER_SITES = 'WWFFWFFWFFWWWWFWWFFWWWWFFFWFWWFFFFF'
const V1_BUILD = { version: 'v1', codeHash: GANGSWAP_ROUTER_CODE_HASH, sites: GANGSWAP_ROUTER_SITES }
const V2_BUILD = { version: 'v2', codeHash: '0xa5d68f95873aed3305482a35ba5e41d7ca7ba67a3a78b947536fa51edb8f948f', sites: 'WWFFWFFWFFWWWWFWWFFWWWWFFFWFWWFFFFF' }
const V3_BUILD = { version: 'v3', multiQuote: true, codeHash: V2_BUILD.codeHash, sites: V2_BUILD.sites }
const hasV2Rules = (version) => version === 'v2' || version === 'v3'
/**
 * The GangSwap deployments per network. A new deployment is another entry; older entries stay for their tokens.
 * MULTI holds shared multi-quote GangSwap v3 deployments (router.WETH() is chain WBNB; one set serves any eligible non-WBNB quote).
 */
export const GANGSWAP_VERSIONS = {
  mainnet: { WBNB: [
    {
      ...V1_BUILD, migrator: '0x22e13298D48100420F2F386D70D18E498161B20b', factory: '0xd0C15eB66e08596F9F534d0051F691b86Bc584F5',
      router: '0xd685e3432472d0da34903888f96b0D0221bC779c', fees: '0xa9D9a67D724d487f843d37db92162F6728c58900', boost: '0x42A3dBcBb2339f52AE332cc480766003C43f1416',
    },
    {
      ...V2_BUILD, migrator: '0xAEFD8822DB56D81d809f693678f4Dfc929175b12', factory: '0x9FAE6b2e1E8c2D6dDCfB5aC0fcA355d9d4D85778',
      router: '0x4e3Cb8c1974F49ac4DdD1747eaA59f8f6Fe7DABb', fees: '0xF26a127b7ae75F9cFb1fb76E8BfD31E8d96edC84', boost: '0xAb952B1dc9c9A49d4e4e1B19de475737F1103cb6',
    },
  ], GANG: [
    {
      ...V2_BUILD, migrator: '0x9BaFDE820C834bc5EccF7E98345e9DeBd87D3C5C', factory: '0x1680eF4f7626F4EE8bEF67d5977da82993251484',
      router: '0x259eeEBA195d0d28F76AE42Cc43f62C761739574', fees: '0x8392D62A9a26f29E4098E6241d04A7002C964b1a', boost: '0x39B0a809a84F80D7Dd1ac3074b493FC96e0Afc5c',
    },
  ], MULTI: [
    {
      ...V3_BUILD, migrator: '0x1C8F7C998d6908B6DC6bDFA8cd73420E5d21D70C', factory: '0x16c98160ECF91edb2fF437114e2C35f7F325F395',
      router: '0xA6Fc5DDeDf214340c07c54Eea344fDb013e0255E', fees: '0x4749E94dDE232d30f5dce06E4B06bCC64744B440', boost: '0x668a90cdAdD6D3AF25C75e45F54Da6549C6eeB71',
    },
  ] },
  testnet: { WBNB: [
    {
      ...V1_BUILD, migrator: '0x1B942d7eA4B9C2229e6776150d989ab1E6aDD36A', factory: '0x90aF66E555E8C90fFFd0780cF4ca56A8313CEA36',
      router: '0x1EAdAEe9b7C04Db9b828CcC342c3Ef2355722d94', fees: '0xDbA8FEBB6aC9Da3eEb9A8805E4053C42763B7236', boost: '0xBcE63184f8BA913eD1dE6002fEdDe587305F00Ea',
    },
    {
      ...V2_BUILD, migrator: '0x343767BE5FB3A0F5906788B56B7120bE508f2D1E', factory: '0x172f7c853f590E01F10167A6850B74a86746689a',
      router: '0xbf433dDf64f64f4Fcd57C987AD002c5530E91d9D', fees: '0x466Da84c5E4979f212f6cac53BF85a89108a8fe3', boost: '0x18F6117796f2c90A86b4D159FF733e60b59ad705',
    },
  ], GANG: [
    {
      ...V2_BUILD, migrator: '0xb6669ebf864f0bfb95f94bcab94ff08eedc34f1f', factory: '0xf990ec8fee09651c89a222dda248571860d5ec85',
      router: '0xa52b007138f85714ac47c171c7a125acae1ca3bc', fees: '0xa0ef393dc148a34c3dbbbd49c96510792eb45f62', boost: '0x9c4debedc0c64e809dc544cf9e633a57bf5dd097',
    },
  ], MULTI: [
    {
      ...V3_BUILD, migrator: '0xd1Ff119aB9CE8641eFbC07Aa8d46AFE26fd89423', factory: '0x3898b3a0298420BDFa5Aa61c745a95c560254881',
      router: '0x159D6a06C87FD40BA28885a73346018a63b72bb5', fees: '0x0AE1031e752Af587887eABf82B1be109870087b2', boost: '0x82E7860A3D2c350AC039F6106aA61BBbf28e174E',
    },
  ] },
}
const versions = (net) => Object.values(GANGSWAP_VERSIONS[net]).flat()
const netOf = (ctx) => (Number(ctx.chainId) === 56 ? 'mainnet' : 'testnet')
const fallbackQuoteSymbol = (ctx, quote) => same(quote, GANG_QUOTE[netOf(ctx)]) ? 'GANG' : 'QUOTE'
const quoteSymbolOf = (ctx, quote) => same(quote, ctx.wbnb) ? 'WBNB' : fallbackQuoteSymbol(ctx, quote)
/** Every router build this CLI knows: what a router named by the env must be one of. */
const knownBuilds = () => [V1_BUILD, V2_BUILD, V3_BUILD, ...versions('mainnet'), ...versions('testnet')]
const fromEnv = (routers) => routers.map((router) => ({ router, builds: knownBuilds(), env: true }))
/**
 * The routers a token of this network may trade on: { router, builds, env }. The pinned ones and every one the
 * network's env lists (comma-separated; one pinned already is not added again). Whichever way, a router is used only for its own version's tokens and after every check (verifyRouter).
 */
function candidates(net, quoteSymbol) {
  const env = process.env[ROUTER_ENV[net]]
  const all = versions(net).filter((v) => v.router)
  const forQuote = quoteSymbol === undefined ? all
    : quoteSymbol === 'WBNB' ? (GANGSWAP_VERSIONS[net].WBNB ?? []).filter((v) => v.router)
    : quoteSymbol === 'GANG' ? [...(GANGSWAP_VERSIONS[net].GANG ?? []), ...(GANGSWAP_VERSIONS[net].MULTI ?? [])].filter((v) => v.router)
    : (GANGSWAP_VERSIONS[net].MULTI ?? []).filter((v) => v.router)
  const pinned = forQuote.map((v) => ({ router: v.router, builds: [v], env: false }))
  const listed = [...new Map((env ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => [x.toLowerCase(), x])).values()]
  return [...pinned, ...fromEnv(listed.filter((x) => !all.some((p) => p.router.toLowerCase() === x.toLowerCase())))]
}
/** Every GangSwapRouter address this run knows on `testnet` / mainnet (the env's too), whatever its version. */
export const gangSwapRouterAddresses = (testnet) => [...new Map(candidates(testnet ? 'testnet' : 'mainnet').map(({ router }) => [router.toLowerCase(), router])).values()]

const GRAD_CFG = '(uint128 seed, uint96 minBuy, uint8 entries, uint16 lastBps, uint16 carryBps, uint32 refundAfter, uint16 promoteBps, uint32 promoteWindow)'
const QUOTE_REGISTRY_ABI = parseAbi(['function quoteRegistry() view returns (address)', 'function graduationAmount(address quote) view returns (uint256)'])

export const GANGSWAP_PAD_ABI = parseAbi([
  'function gangSwapMigrator() view returns (address)',
  'function gangSwapMigratorFor(address quote) view returns (address)',
  'function gangSwapDefaultMigrator() view returns (address)',
  'function gangSwapAnyQuoteConfig() view returns (bool allowAny, uint128 minDepthBnb)',
  'function gangSwapQuoteBlocked(address quote) view returns (bool)',
  'function createGangSwapQuoted(string name, string symbol, string logoURI, string metaURI, address quote, address refPool, uint256 gradBnb, address migrator) returns (address token)',
  `function createGangSwapQuotedWithGradReward(string name, string symbol, string logoURI, string metaURI, address quote, address refPool, uint256 gradBnb, address migrator, ${GRAD_CFG} cfg) returns (address token)`,
  'error GangSwapQuoteNeedsFixedGrad()',
  'error GangSwapUnexpectedRefPool()',
  'error BadGangSwapConfig()',
  'event GangSwapMigratorSetFor(address indexed quote, address indexed migrator)',
  'event GangSwapDefaultMigratorSet(address indexed migrator)',
  'event GangSwapAnyQuoteSet(bool allowAny, uint128 minDepthBnb)',
  'event GangSwapQuoteBlockedSet(address indexed quote, bool blocked)',
  'function gangSwapMigratorOf(address token) view returns (address)',
  'function createGangSwap(string name, string symbol, string logoURI, string metaURI, uint256 gradBnb, address migrator) returns (address token)',
  // the same with a graduation reward the creator seeds in WBNB (docs/SPEC-GANGSWAP-GRAD-REWARD-2026-11-25.md); cfg as gradreward.js's
  'function createGangSwapWithGradReward(string name, string symbol, string logoURI, string metaURI, uint256 gradBnb, address migrator, (uint128 seed, uint96 minBuy, uint8 entries, uint16 lastBps, uint16 carryBps, uint32 refundAfter, uint16 promoteBps, uint32 promoteWindow) cfg) returns (address token)',
  'error GangSwapNotOpen()', 'error GangSwapVersionChanged(address current)', 'error WrongGangSwapMigrator()',
  'event GangSwapCreated(address indexed token, address indexed migrator)',
  'event GangSwapMigratorSet(address indexed migrator)',
])
export const gangSwapCreateFunction = (quoted, reward) => `createGangSwap${quoted ? 'Quoted' : ''}${reward ? 'WithGradReward' : ''}`
const isQuotedCreate = (d) => d.functionName.includes('Quoted')
const isRewardCreate = (d) => d.functionName.endsWith('WithGradReward')

const GRAD_REFUSALS = parseAbi(['error GradNotOpen()', 'function claimGradReward(address token) returns (uint256 amount)'])
const KIND_ABI = parseAbi(['function kindOf(address token) view returns (uint8)'])
const CREATOR_ABI = parseAbi(['function curves(address token) view returns (address creator, address quote, uint128 realQuote, uint128 sold, uint128 gradAmt, uint128 virtualQuote, bool graduated, uint16 buyTaxBps, uint16 sellTaxBps, uint16 dividendBps, address pair, address refPair)'])
const MIGRATOR_ABI = parseAbi([
  'function factory() view returns (address)', 'function boost() view returns (address)',
  'event GangSwapMigrated(address indexed token, address indexed pair, address indexed pad, uint256 tokenAmount, uint256 seed, uint256 virtualReserve, uint256 lp)',
])
const FACTORY_ABI = parseAbi([
  'function fees() view returns (address)', 'function migrator() view returns (address)', 'function getPair(address, address) view returns (address)',
  'function INIT_CODE_PAIR_HASH() view returns (bytes32)',
])
const PAIR_ABI = parseAbi([
  'function factory() view returns (address)',
  'function token0() view returns (address)', 'function getReserves() view returns (uint112, uint112, uint32)',
  'function virtualReserve() view returns (uint256)', 'function realQuoteReserve() view returns (uint256)', 'function feeAccrued() view returns (uint256)',
  'function getAmountOut(uint256 amountIn, address tokenIn) view returns (uint256 amountOut)',
  'event FeeTaken(uint256 feeQuote, uint256 feeTokenBurned)',
])
const SWAP_EVENT_ABI = parseAbi(['event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)'])
const FEE_TAKEN_TOPIC = toEventSelector('FeeTaken(uint256,uint256)')

/** A pair that emitted FeeTaken also reports swap quantities. The quote output in Swap is net of any fee. */
export function gangSwapEventDecoders(logs) {
  const pairs = new Set(logs.filter((log) => log.topics[0] === FEE_TAKEN_TOPIC).map((log) => log.address.toLowerCase()))
  return (log) => pairs.has(log.address.toLowerCase()) ? [SWAP_EVENT_ABI] : null
}
const BOOST_ABI = parseAbi([
  'function boosts(address token) view returns (address pair, uint64 lastStepAt, bool quoteIs0, uint128 v, uint128 left)',
  'function nextStep(address token) view returns (uint256 quoteIn, bool ready)',
  'event BoostRegistered(address indexed token, address indexed pair, uint256 v)',
  'event BoostStep(address indexed token, uint256 quoteIn, uint256 tokensBurned, uint256 left)',
])
const BOOST_V3_ABI = parseAbi([
  'function boosts(address token) view returns (address pair, uint64 lastStepAt, bool quoteIs0, address quote, uint128 v, uint128 left)',
  'function nextStep(address token) view returns (uint256 quoteIn, bool ready)',
  'event BoostRegistered(address indexed token, address indexed pair, address indexed quote, uint256 v)',
  'event BoostStep(address indexed token, uint256 quoteIn, uint256 tokensBurned, uint256 left)',
])
export const GANGSWAP_FEES_ABI = parseAbi([
  'function CREATOR_BPS() view returns (uint256)', 'function creatorFeeOf(address token) view returns (uint256)',
  'function claim(address token, address to) returns (uint256 amount)', 'function collect(address pair) returns (uint256 amount)',
  'function windowClosed(address token) view returns (bool)',
  'error ZeroAddress()', 'error UnknownPair()', 'error NotCreator()', 'error ZeroAmount()', 'error OnlyBoost()',
  'event FeesCollected(address indexed pair, address indexed token, uint256 amount, uint256 toCreator)',
  'event WindowClosed(address indexed token)', 'event PlatformFlushed(uint256 amount)', 'event PlatformDeferred(uint256 pending)',
  // the pad's creator fee has an event of the same signature with `to` indexed too: the topic count tells them apart
  'event CreatorFeeClaimed(address indexed token, address indexed creator, address to, uint256 amount)',
])
export const GANGSWAP_V3_FEES_ABI = parseAbi([
  'function CREATOR_BPS() view returns (uint256)', 'function creatorFeeOf(address token) view returns (uint256)',
  'function claim(address token, address to) returns (uint256 amount)', 'function collect(address pair) returns (uint256 amount)',
  'function windowClosed(address token) view returns (bool)',
  'function pendingPlatformOf(address quote) view returns (uint256)',
  'function flushPlatform(address quote) returns (uint256 amount)',
  'error ZeroAddress()', 'error UnknownPair()', 'error NotCreator()', 'error ZeroAmount()', 'error OnlyBoost()',
  'event FeesCollected(address indexed pair, address indexed token, address indexed quote, uint256 amount, uint256 toCreator)',
  'event WindowClosed(address indexed token)',
  'event PlatformFlushed(address indexed quote, uint256 amount)',
  'event PlatformDeferred(address indexed quote, uint256 pending)',
  'event CreatorFeeClaimed(address indexed token, address indexed creator, address to, address quote, uint256 amount)',
])
export const GANGSWAP_ROUTER_ABI = parseAbi([
  'function factory() view returns (address)', 'function WETH() view returns (address)',
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
])
const ERC20_ABI = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address, address) view returns (uint256)', 'function symbol() view returns (string)'])
/** What `gang tx` decodes a GangSwap tx's logs with. */
export const GANGSWAP_EVENT_ABIS = [GANGSWAP_PAD_ABI, MIGRATOR_ABI, BOOST_ABI, BOOST_V3_ABI, GANGSWAP_FEES_ABI, GANGSWAP_V3_FEES_ABI, PAIR_ABI]
export const HINTS = {
  GangSwapQuoteNeedsFixedGrad: 'dedicated-migrator GangSwap quotes require a fixed graduation amount in the QuoteRegistry',
  GangSwapUnexpectedRefPool: 'WBNB GangSwap takes no --ref-pool: drop --ref-pool or supply a non-WBNB --quote',
  BadGangSwapConfig: 'invalid GangSwap configuration',
  GangSwapNotOpen: 'GangSwap is not open for this quote on this network yet: leave --venue out (PancakeSwap)',
  GangSwapVersionChanged: 'the pad gives new tokens another GangSwap version now (reason: its migrator) than the one this create names, so nothing was created: re-run the create to see the new version and confirm it',
}

/** All versions charge 1%. */
export const FEE_BPS = 100n
const BPS = 10_000n
const BOOST_STEPS = 40n
const BOOST_CAP_BPS = 50n
const FEE_GRACE_SECONDS = 60n
const V2_FEE_RULE = 'Buys and sells pay a 1% WBNB fee. All fees go to the platform during the buy-back, for one minute after its last step, and on the first collection after that. Later collections split 70% to the creator and 30% to the platform.'
const FEE_RULES = {
  v1: 'Buys pay a 1% WBNB fee, split 70% to the creator and 30% to the platform. The 1% sell fee is paid in tokens and burned.',
  v2: V2_FEE_RULE,
  v3: V2_FEE_RULE,
}
const feeRule = (version, sym) => FEE_RULES[version].replace('WBNB', sym)
const V2_QUOTED_WITH = 'GangSwap pair getAmountOut (effective reserves, 1% WBNB fee)'
const QUOTED_WITH = { v1: 'getReserves (effective), 1% fee', v2: V2_QUOTED_WITH, v3: V2_QUOTED_WITH }
const quotedWith = (version, sym) => QUOTED_WITH[version].replace('WBNB', sym)
/** Share of the real quote liquidity from which a trade is warned about, in %. */
const LARGE_PCT = 10
// well above what a swap takes (about 150k–200k); used as the limit when the swap can't be estimated yet
const GAS_FLOOR = 300_000n

export const PANCAKE_WARNING = 'trade this token on its GangSwap pair only: a PancakeSwap pool of it was made by someone else, not by its graduation'
const UPDATE_CLI = 'update the CLI: npm i -g @gangfun/cli@latest'
const VENUE_LINE = 'trades on GangSwap after graduation, not PancakeSwap'

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase()
const short = (e) => e?.shortMessage || String(e?.message || e).split('\n')[0]
const isZero = (a) => !a || same(a, zeroAddress)
/** The contract answered with a revert (or had no such function), as opposed to the RPC failing (-32603 included). */
const isRevert = (e) => !e?.walk?.((x) => x?.code === -32603)
  && !!e?.walk?.((x) => ['ContractFunctionRevertedError', 'ContractFunctionZeroDataError', 'AbiDecodingZeroDataError', 'ExecutionRevertedError'].includes(x?.name) || x?.code === 3)
/** The distinct non-empty revert data an error carries, lowercased, in the shapes nodes nest it ({ data }, { data: { data } }, Parity's "Reverted 0x…", …). Never its messages. Pure. */
export function revertData(e) {
  const found = new Set()
  const dig = (d, depth) => {
    if (typeof d === 'string') {
      const m = /^(?:Reverted )?(0x(?:[0-9a-f]{2})+)$/i.exec(d.trim())
      if (m) found.add(m[1].toLowerCase())
    } else if (d && typeof d === 'object' && depth < 5) {
      for (const k of Object.keys(d)) if (['data', 'result', 'return', 'error', 'originalError', 'cause'].includes(k) || /^0x[0-9a-f]{64}$/i.test(k)) dig(d[k], depth + 1)
    }
  }
  for (let x = e, n = 0; x && typeof x === 'object' && n < 10; x = x.cause, n++) dig(x.data, 0)
  return [...found]
}
/** Whether a revert's data is there but in no shape revertData knows. Pure. */
function oddRevertData(e) {
  if (revertData(e).length) return false
  const odd = (d, depth = 0) => {
    if (typeof d === 'string') return /0x[0-9a-f]/i.test(d) || (depth === 0 && !/^(Reverted)?\s*$|^(Reverted )?0x$/i.test(d))
    if (Array.isArray(d)) return d.length > 0
    return !!d && typeof d === 'object' && (depth > 5 || Object.values(d).some((x) => odd(x, depth + 1)))
  }
  for (let x = e, n = 0; x && typeof x === 'object' && n < 10; x = x.cause, n++) if (odd(x.data)) return true
  return false
}
/** A revert that carries no data at all. geth also reports one as -32000 "execution reverted"; -32603 is the node's own failure. */
const bareRevert = (e) => !revertData(e).length && !oddRevertData(e)
  && (isRevert(e) || !!e?.walk?.((x) => x?.code === -32000 && /^execution reverted/i.test(x?.details ?? '')))
const rpcError = (what, e) => Object.assign(new PoolError(`RPC error while ${what}: ${short(e)}`, { hint: 're-run; set GANG_RPC_URL / GANG_TESTNET_RPC_URL if the RPC keeps failing' }), { rpc: true })

// ---------------------------------------------------------------- create

/**
 * Whether ctx's pad creates GangSwap tokens: { open: true, migrator } (the version a new token gets now) | { open: false,
 * why } | { unread }. A pad without gangSwapMigrator(), with it 0, or that keeps no version per token (no
 * gangSwapMigratorOf: its tokens could not be traded here) is not open; anything else that fails is the RPC.
 */
export async function gangSwapSupport(ctx, quote = ctx.wbnb) {
  const quoted = !same(quote, ctx.wbnb)
  const net = netOf(ctx)
  const isGang = same(quote, GANG_QUOTE[net])
  const label = isGang ? 'GANG' : 'This quote'
  const why = quoted ? `${label} GangSwap is not open on ${net} yet` : 'GangSwap is not open on this network yet'
  if (quoted && !GANGSWAP_VERSIONS[net].MULTI.length && (!isGang || !GANGSWAP_VERSIONS[net].GANG.length)) return { open: false, why }
  if (ctx.gen !== PAD3_GEN) return { open: false, why }
  let migrator
  try {
    migrator = quoted
      ? await ctx.read(ctx.pad, GANGSWAP_PAD_ABI, 'gangSwapMigratorFor', [quote])
      : await ctx.read(ctx.pad, GANGSWAP_PAD_ABI, 'gangSwapMigrator')
    if (!isZero(migrator)) await ctx.read(ctx.pad, GANGSWAP_PAD_ABI, 'gangSwapMigratorOf', [zeroAddress])
  } catch (e) {
    if (missingRead(e) || (quoted && bareRevert(e))) return { open: false, why }
    return { unread: short(e) }
  }
  if (isZero(migrator)) return { open: false, why }
  if (quoted) {
    const dedicated = isGang && GANGSWAP_VERSIONS[net].GANG.some((v) => same(v.migrator, migrator))
    const shared = GANGSWAP_VERSIONS[net].MULTI.some((v) => same(v.migrator, migrator))
    if (!dedicated && !shared) {
      return { open: false, why: `${isGang ? 'GANG' : 'Quoted'} GangSwap version changed: the pad names a migrator not in the CLI deployment table`, migrator }
    }
    if (dedicated) {
      try {
        const registry = await ctx.read(ctx.pad, QUOTE_REGISTRY_ABI, 'quoteRegistry')
        if (isZero(registry) || await ctx.read(registry, QUOTE_REGISTRY_ABI, 'graduationAmount', [quote]) === 0n) {
          return { open: false, why: 'GANG has no fixed graduation amount in the QuoteRegistry' }
        }
      } catch (e) { return { unread: short(e) } }
    }
  }
  return { open: true, migrator }
}

/**
 * Whether ctx's pad serves createGangSwapWithGradReward in the very shape the create will take (inside createWithSalt
 * with abcd on, inside createWithAgentWindow with `windowMinutes`): { open: true } | { open: false, why } | { unread }.
 * Nothing on the pad names the entry, so it is asked with an empty config, which it refuses as such (BadGradConfig)
 * before anything else. A pad without it answers a bare revert, a wrapper that does not list it its own error; only
 * those exact answers count, anything else is { unread } (the create is not built either way).
 */
export async function gangSwapGradSupport(ctx, windowMinutes = null, quote = ctx.wbnb, migrator = zeroAddress, refPool = zeroAddress) {
  const where = netOf(ctx) === 'mainnet' ? 'BSC mainnet' : 'the BSC testnet'
  const no = { open: false, why: `GangLaunchpad 3.0 on ${where} has no graduation reward for GangSwap tokens yet (the pad is not upgraded for it)` }
  if (ctx.gen !== PAD3_GEN) return no
  const none = { seed: 0n, minBuy: 0n, entries: 0, lastBps: 0, carryBps: 0, refundAfter: 0, promoteBps: 0, promoteWindow: 0 }
  const quoted = !same(quote, ctx.wbnb)
  const isGang = same(quote, GANG_QUOTE[netOf(ctx)])
  let data = encodeFunctionData({ abi: GANGSWAP_PAD_ABI, functionName: gangSwapCreateFunction(quoted, true),
    args: ['', '', '', '', ...(quoted ? [quote, refPool, parseUnits('9', 18), migrator] : [0n, zeroAddress]), none] })
  try {
    if (await vanityDeployer(ctx)) data = encodeFunctionData({ abi: VANITY_ABI, functionName: 'createWithSalt', args: [`0x${'00'.repeat(32)}`, data] })
    if (windowMinutes !== null) data = wrapCreate(windowMinutes, data)
  } catch (e) { return { unread: short(e) } }
  // the raw request: viem's call() loses the error of a node that nests its revert data deeper than { data: { data } }
  const ask = (d) => ctx.client.request({ method: 'eth_call', params: [{ to: ctx.pad, data: d }, 'latest'] })
  try { await ask(data) } catch (e) {
    const got = revertData(e)
    if (got.length > 1) return { unread: 'the node returned conflicting revert data' }
    const is = (name) => got[0] === toFunctionSelector(`${name}()`)
    if (is('BadGradConfig')) return { open: true }
    if (is('GradNotOpen')) return { open: false, why: 'the graduation reward is closed on this pad' }
    if (quoted && is('GangSwapNotOpen')) return { open: false, why: `${isGang ? 'GANG' : 'This quote'} GangSwap is not open on ${netOf(ctx)} yet` }
    if (quoted && is('GangSwapQuoteNeedsFixedGrad')) return { open: false, why: `${isGang ? 'GANG' : 'This quote'} has no fixed graduation amount in the QuoteRegistry` }
    if (quoted && got[0]?.slice(0, 10) === toFunctionSelector('GangSwapVersionChanged(address)')) {
      return { open: false, why: `${isGang ? 'GANG' : 'Quoted'} GangSwap version changed: re-run create to check the current deployment` }
    }
    if (is('BadVanityCall') || is('BadAgentWindowCall')) return no
    if (got.length) return { unread: `the pad answered an unexpected error (${got[0].slice(0, 10)})` }
    if (oddRevertData(e)) return { unread: 'the node returned revert data in a shape this CLI does not know' }
    if (!bareRevert(e)) return { unread: short(e) }
    // no revert data: a pad without the entry, or a node that drops it. A call every pad with a graduation reward refuses
    // with data (NotGradState) tells which
    const known = await ask(encodeFunctionData({ abi: GRAD_REFUSALS, functionName: 'claimGradReward', args: [zeroAddress] })).then(() => [], revertData)
    return known.length === 1 && known[0] === toFunctionSelector('NotGradState()') ? no : { unread: 'the RPC node does not return revert data' }
  }
  return { unread: 'the pad answered a create with an empty config without an error' }
}

/** What the create preview says about --venue gangswap. `gradReward`: with a graduation reward. */
export const gangSwapCreateView = ({ migrator, version, quoteSymbol = 'WBNB' }, routerWarning = null, gradReward = false) => ({
  name: 'gangswap',
  ...(routerWarning && { routerWarning }),
  version: migrator,
  protocolVersion: version,
  versionNote: `the GangSwap version is fixed at this create, for good: GangSwapMigrator ${migrator}. The create names it: if the pad gives new tokens another version before the tx lands, the tx reverts (GangSwapVersionChanged) and nothing is created. A later version never changes this token's pool, fees or router`,
  permanent: 'PERMANENT: the venue is fixed at this create, for good; nobody can move the token to PancakeSwap later',
  trading: `${VENUE_LINE}: only GangSwapRouter (gang buy / gang sell) and tools that support GangSwap trade it, and sites such as DexScreener may not list it. A PancakeSwap pool of this token would be someone else's`,
  buyBack: `a scheduled buy-back and burn starts at graduation. ${hasV2Rules(version) ? 'About 40 steps in quiet conditions, up to about 140. Each step is capped at 0.5% of the effective quote reserve.' : 'About 40 steps over about 5 minutes.'}`,
  fee: feeRule(version, quoteSymbol),
  terms: `${quoteSymbol} quote, untaxed, no modules (no bond, promoter share, base, vault, countdown reward or recipient). ${gradReward ? 'With the graduation reward you fund (see gradReward): it is paid from your seed only, never from the curve, the fees, the GangSwap pool or its buy-back' : 'No graduation reward'}.`,
})

/** The GangSwap create a tx input is, unwrapped from createWithSalt / createWithAgentWindow (decoded), or null. */
function gangSwapCall(input) {
  let data = input
  for (let i = 0; i < 3 && typeof data === 'string'; i++) {
    let d
    try { d = decodeFunctionData({ abi: [...GANGSWAP_PAD_ABI, ...VANITY_ABI, ...AGENT_WINDOW_ABI], data }) } catch { return null }
    if (d.functionName.startsWith('createGangSwap')) return d
    if (d.functionName !== 'createWithSalt' && d.functionName !== 'createWithAgentWindow') return null
    data = d.args[1]
  }
  return null
}
/** true when a tx input is (or wraps) createGangSwap / createGangSwapWithGradReward. */
export const asksGangSwap = (input) => !!gangSwapCall(input)

/**
 * Why a reverted GangSwap create reverted, when it was the version (GangSwapVersionChanged), closed (GangSwapNotOpen; the reward:
 * GradNotOpen) or the reward's seed (a bare revert, and the creator's quote balance or its allowance to the pad was short of it):
 * { gangSwap } to add to the result, else {}. Replays the call on the state before its block and on that block's own: the
 * state the tx ran on is somewhere between. `reverted` is said only when both give the cause (certain); one of them
 * alone is `mayBe`, with what the other allows left open. Best effort: anything else, or a node without that state, adds
 * nothing. `tx`: the transaction, or a function that reads it (called only for a reverted tx to a 3.0 pad).
 */
export async function gangSwapRevert(ctx, { status, to, tx }) {
  if (status !== 'reverted' || to === null) return {}
  const net = netOf(ctx)
  const pads = gangGens(net === 'testnet').filter((g) => g.gen === PAD3_GEN).map((g) => g.pad)
  try {
    if (typeof tx === 'function' && to && !pads.some((p) => same(p, to))
      && !gangSwapRouterAddresses(net === 'testnet').some((r) => same(r, to))
      && !versions(net).some((v) => same(v.fees, to))) {
      const factory = await ctx.client.readContract({ address: to, abi: PAIR_ABI, functionName: 'factory' })
      if (!versions(net).some((v) => same(v.factory, factory))) return {}
    }
    const t = typeof tx === 'function' ? await tx() : tx
    if (!t?.blockNumber || !t.to) return {}
    if (!pads.some((p) => same(p, t.to))) return await swapRevert(ctx, t, net)
    const d = gangSwapCall(t.input)
    if (!d) return {}
    const before = await replayCause(ctx, t, d, t.blockNumber - 1n)
    if (before === null) return {}
    const at = await replayCause(ctx, t, d, t.blockNumber).catch(() => null)
    const c = before ?? at
    if (!c) return {}
    const certain = !!before && at?.error === before.error && (c.error !== SEED || at.kinds.some((k) => before.kinds.includes(k)))
    const kinds = certain && c.error === SEED ? before.kinds.filter((k) => at.kinds.includes(k)) : c.kinds
    const hint = c.error === SEED
      ? `the create pulls a ${c.seed} ${c.quoteSymbol} reward seed from the creator, ${certain ? 'but' : 'and on the state checked'} ${kinds.map((k) => (k === 'wbnb' ? `it held ${c.wbnb} ${c.quoteSymbol}` : `it had approved the pad for ${c.approved} ${c.quoteSymbol}`)).join(' and ')}`
      : c.hint
    return { gangSwap: {
      created: false, ...(certain ? { reverted: c.error } : { mayBe: c.error }), certain, ...(c.reason && { current: c.reason }), ...(c.error === SEED && { seed: c.seed, ...(c.quoteSymbol === 'WBNB' ? { wbnb: c.wbnb } : c.quoteSymbol === 'GANG' ? { gang: c.wbnb, quote: 'GANG' } : { quoteBalance: c.wbnb, quote: c.quoteSymbol }), approved: c.approved }),
      hint: `${certain ? '' : 'it may be this, but the state changed around its block (or could not be read), so another cause, e.g. too little gas, is possible: '}${hint}${isRewardCreate(d) ? `. ${earlierCreate(t.from, netOf(ctx) === 'testnet')}` : ''}`,
      source: `a replay of the call${c.error === SEED ? ` and the wallet's ${c.quoteSymbol}` : ''}, ${certain ? 'before its block and at it' : before ? 'before its block only' : 'at the end of its block only'}`,
    } }
  } catch { /* nothing to add */ }
  return {}
}

async function swapRevert(ctx, tx, net) {
  const sets = versions(net)
  const fees = sets.some((v) => same(v.fees, tx.to))
  const router = gangSwapRouterAddresses(net === 'testnet').some((r) => same(r, tx.to))
  if (!fees && !router) {
    if (tx.input.slice(0, 10) !== toFunctionSelector('swap(uint256,uint256,address,bytes)')) return {}
    const factory = await ctx.client.readContract({ address: tx.to, abi: PAIR_ABI, functionName: 'factory', blockNumber: tx.blockNumber })
    if (!sets.some((v) => same(v.factory, factory))) return {}
  }
  const replay = async (blockNumber) => {
    try { await ctx.client.call({ account: tx.from, to: tx.to, data: tx.input, value: tx.value, gas: tx.gas, blockNumber }) } catch (e) {
      if (!fees) return swapReason(e)
      const reason = feesRevertOf(e)
      if (GANGSWAP_FEES_ABI.some((a) => a.type === 'error' && a.name === reason?.error)) return reason
    }
    return null
  }
  const [before, at] = await Promise.all([replay(tx.blockNumber - 1n), replay(tx.blockNumber)])
  // The router checks the deadline against the tx's block timestamp before pricing the swap.
  const expiredAt = router && /^GangSwap(?:V2)?Router: EXPIRED$/.test(at?.error ?? '')
  const why = expiredAt ? at : before ?? at
  if (!why) return {}
  const sameReason = !!before && before.error === at?.error
  const certain = expiredAt || sameReason
  return { gangSwap: {
    ...(certain ? { reverted: why.error } : { mayBe: why.error }), certain, ...(why.hint && { hint: why.hint }),
    source: `a replay of the call, ${sameReason ? 'before its block and at it' : why === before ? 'before its block only' : 'at the end of its block only'}`,
  } }
}
const SEED = 'seed not covered'
const earlierCreate = (from, testnet) => {
  const tn = testnet ? ' --testnet' : ''
  return `This transaction created nothing, but an earlier create from this wallet may already have succeeded and pulled the seed: check its tx hash (gang tx --hash <hash>${tn}) and the tokens this wallet created (gang creator-fee --from ${from}${tn}, unless it says scanNote or unreadNote: then the list is not complete) first, and re-run the create only once sure none succeeded, or it makes a second token and pays a second seed`
}

/** One replay of a reverted create at `blockNumber`: undefined when it passes, null when its failure is not one we name, else { error, … }. */
async function replayCause(ctx, t, d, blockNumber) {
  try {
    await ctx.client.call({ account: t.from, to: t.to, data: t.input, value: t.value, gas: t.gas, blockNumber })
    return undefined
  } catch (e) {
    const r = revertIn(e, [GANGSWAP_PAD_ABI, GRAD_REFUSALS], { ...HINTS, GradNotOpen: 'the graduation reward is closed on this pad: drop --grad-reward' })
    if (['GangSwapVersionChanged', 'GangSwapNotOpen', 'GangSwapQuoteNeedsFixedGrad', 'GangSwapUnexpectedRefPool', 'BadGangSwapConfig', 'GradNotOpen'].includes(r?.error)) return r
    // a bare revert of a reward create: the pull of its seed, when the creator's quote balance or allowance was short of it there
    if (!isRewardCreate(d) || !bareRevert(e)) return null
    const seed = d.args.at(-1)?.seed
    const quoted = isQuotedCreate(d)
    const wbnb = quoted ? d.args[4] : padNets('v3')[netOf(ctx)].wbnb
    const ask = (functionName, args) => ctx.client.readContract({ address: wbnb, abi: ERC20_ABI, functionName, args, blockNumber })
    const [have, approved] = await Promise.all([ask('balanceOf', [t.from]), ask('allowance', [t.from, t.to])])
    const kinds = [have < seed && 'wbnb', approved < seed && 'approved'].filter(Boolean)
    const w = (x) => formatUnits(x, 18)
    const sym = quoted ? ((await ctx.client.readContract({ address: wbnb, abi: ERC20_ABI, functionName: 'symbol', blockNumber }).catch(() => null)) || fallbackQuoteSymbol(ctx, wbnb)) : 'WBNB'
    return kinds.length ? { error: SEED, kinds, seed: w(seed), wbnb: w(have), approved: w(approved), quoteSymbol: sym } : null
  }
}

/** { input } of a landed tx that went to a 3.0 pad and made no GangSwap token, for gangSwapCreateCheck (inputUnread when it could not be read); { input: null } for any other. */
export async function createInput(ctx, receipt, events) {
  const pads = gangGens(netOf(ctx) === 'testnet').filter((g) => g.gen === PAD3_GEN).map((g) => g.pad)
  if (receipt.status !== 'success' || events.some((e) => e.event === 'GangSwapCreated') || !pads.some((p) => same(p, receipt.to))) return { input: null }
  return ctx.client.getTransaction({ hash: receipt.transactionHash }).then((t) => ({ input: t.input }), () => ({ input: null, inputUnread: true }))
}

/**
 * A landed create, checked: `events` as gang tx decodes them (event, contract, token, migrator), `input` the tx's calldata and
 * `sender` its from (null when unread). { gangSwap: … } to add to the result, or {} when the tx has nothing to do with a GangSwap create.
 */
export async function gangSwapCreateCheck(ctx, { status, events, input, inputUnread = false, sender = null }) {
  // only a GangLaunchpad 3.0 pad's own event counts
  const pads = gangGens(netOf(ctx) === 'testnet').filter((g) => g.gen === PAD3_GEN).map((g) => g.pad)
  const made = (events ?? []).filter((e) => e.event === 'GangSwapCreated' && pads.some((p) => same(p, e.contract)))
  if (!made.length) {
    if (status === 'success' && inputUnread) return { gangSwapUnread: 'the tx\'s input could not be read, so whether it was a GangSwap create is not checked' }
    if (status !== 'success' || !pads.length || !asksGangSwap(input)) return {}
    return { gangSwap: { verified: false, error: 'this tx asked for a GangSwap token, but no GangSwapCreated event of the pad is in its receipt: do not treat its token as one (gang info reads its kind)' } }
  }
  // one tx can make several (a contract or a batch): each is checked, and says whose it is
  const rows = await Promise.all(made.map(async ({ token, contract, migrator }) => {
    let kind, creator, own
    try {
      const [k, c, m] = await Promise.all([ctx.read(contract, KIND_ABI, 'kindOf', [token]), ctx.read(contract, CREATOR_ABI, 'curves', [token]),
        ctx.read(contract, GANGSWAP_PAD_ABI, 'gangSwapMigratorOf', [token]).catch((e) => { if (missingRead(e)) return null; throw e })])
      kind = Number(k)
      creator = c[0]
      own = m
    } catch (e) {
      return { token, migrator, verified: null, error: `could not read the token's kind, creator and GangSwap version (RPC error: ${short(e)})`, retry: 'same command again' }
    }
    const other = !!sender && !same(sender, creator) && { creatorIsSender: false, warning: 'this token\'s creator is not the wallet that sent the tx' }
    const row = { token, creator, kindOf: kind, migrator, ...other }
    if (kind !== GANGSWAP_KIND) return { ...row, verified: false, error: 'the pad emitted GangSwapCreated but kindOf is not 4: do not trade it as a GangSwap token' }
    if (isZero(own) || !same(own, migrator)) {
      return { ...row, gangSwapMigratorOf: own, verified: false, error: own === null ? 'the pad does not say which GangSwap version the token has (no gangSwapMigratorOf): not supported by this CLI' : 'the token\'s GangSwap version on the pad (gangSwapMigratorOf) is not the one in its GangSwapCreated event: do not trade it as a GangSwap token' }
    }
    return { ...row, kind: 'gangswap', verified: true, note: `the pad's GangSwapCreated event, kindOf and gangSwapMigratorOf agree: this token ${VENUE_LINE}, on this version (migrator), for good` }
  }))
  if (rows.length === 1) return { gangSwap: rows[0] }
  return { gangSwap: { verified: rows.some((x) => x.verified === false) ? false : rows.some((x) => x.verified === null) ? null : true, tokens: rows } }
}

// ---------------------------------------------------------------- addresses and state

/** `make()` once per ctx and `key` (a failed one is asked again). The keys carry the pad, so a ctx moved to another is safe. */
function cached(ctx, key, make) {
  ctx._gangSwap ??= new Map()
  const k = `${String(ctx.pad).toLowerCase()}:${key.toLowerCase()}`
  let p = ctx._gangSwap.get(k)
  if (!p) {
    p = make()
    ctx._gangSwap.set(k, p)
    p.catch(() => { if (ctx._gangSwap.get(k) === p) ctx._gangSwap.delete(k) })
  }
  return p
}

/** An address one of GangSwap's contracts names, or a PoolError (0, unreadable, RPC). */
async function askAddress(ctx, what, at, abi, fn, args = []) {
  let a
  try { a = await ctx.read(at, abi, fn, args) } catch (e) {
    if (!isRevert(e)) throw rpcError(`reading ${what}`, e)
    throw new PoolError(`${what} is not readable (${fn}): not supported by this CLI`, { pad: ctx.pad, hint: UPDATE_CLI })
  }
  if (isZero(a)) throw new PoolError(`${what} is not set (${fn} is 0)`, { pad: ctx.pad })
  return a
}

/** Display the on-chain symbol for a non-WBNB quote without using it to select a deployment. */
export const gangSwapQuoteSymbol = (ctx, quote) => same(quote, ctx.wbnb) ? 'WBNB'
  : cached(ctx, `quote-symbol:${quote}`, async () => (await ctx.read(quote, ERC20_ABI, 'symbol').catch(() => null)) || fallbackQuoteSymbol(ctx, quote))

/** The GangSwapMigrator (version) `token` got at its create, for good. 0 is an error: never the version new tokens get. */
export const gangSwapMigratorOf = (ctx, token) => cached(ctx, `of:${token}`, () => askAddress(ctx, 'this token\'s GangSwap version', ctx.pad, GANGSWAP_PAD_ABI, 'gangSwapMigratorOf', [token]))

export function gangSwapVersion(ctx, migrator, quote = ctx.wbnb) {
  const net = netOf(ctx)
  const quoteSymbol = quoteSymbolOf(ctx, quote)
  const pool = quoteSymbol === 'WBNB' ? GANGSWAP_VERSIONS[net].WBNB
    : quoteSymbol === 'GANG' ? [...(GANGSWAP_VERSIONS[net].GANG ?? []), ...(GANGSWAP_VERSIONS[net].MULTI ?? [])]
    : (GANGSWAP_VERSIONS[net].MULTI ?? [])
  const deployment = pool?.find((v) => same(v.migrator, migrator))
  if (!deployment) throw new PoolError(`unknown GangSwap version (GangSwapMigrator ${migrator})`, { migrator, hint: UPDATE_CLI })
  return { ...deployment, quote, quoteSymbol }
}

/** The contracts of a known version, checked against the chain. */
const contractsOf = (ctx, migrator, quote) => cached(ctx, `set:${migrator}:${quote}`, async () => {
  const known = gangSwapVersion(ctx, migrator, quote)
  const [factory, boost] = await Promise.all([
    askAddress(ctx, 'the GangSwap factory', migrator, MIGRATOR_ABI, 'factory'), askAddress(ctx, 'the GangSwap boost', migrator, MIGRATOR_ABI, 'boost'),
  ])
  const fees = await askAddress(ctx, 'the GangSwap fees contract', factory, FACTORY_ABI, 'fees')
  if (!same(factory, known.factory) || !same(boost, known.boost) || !same(fees, known.fees)) {
    throw new PoolError(`GangSwap contracts do not match the known ${known.version} deployment`, { migrator, factory, boost, fees, hint: UPDATE_CLI })
  }
  return { migrator, factory, boost, fees, version: known.version, multiQuote: !!known.multiQuote, quote, quoteSymbol: known.quoteSymbol }
})

export async function gangSwapSet(ctx, token, quote = ctx.wbnb) {
  return contractsOf(ctx, await gangSwapMigratorOf(ctx, token), quote)
}

/** Byte-aligned occurrences of PUSH32 <hash> (0x7f + 32 bytes) in runtime code. Pure. */
export function countInitHash(code, hash) {
  const hay = String(code ?? '').toLowerCase().replace(/^0x/, ''), needle = `7f${String(hash).toLowerCase().replace(/^0x/, '')}`
  let n = 0
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) if (i % 2 === 0) n++
  return n
}

/**
 * Runtime code with each PUSH32 of exactly `factory` / `weth` (left-padded) turned into a PUSH32 of zero: { hash, sites },
 * the keccak256 of the result and which of the two each was, in order. Nothing else in the code is touched. Pure.
 */
export function maskedRouter(code, factory, weth) {
  const hex = String(code ?? '').toLowerCase().replace(/^0x/, '')
  const push = (a) => `7f${'0'.repeat(24)}${String(a).toLowerCase().slice(2)}`
  const F = push(factory), W = push(weth)
  const zero = `7f${'0'.repeat(64)}`
  let out = '', sites = ''
  for (let i = 0; i < hex.length;) {
    const word = hex.slice(i, i + 66)
    if (word === F || word === W) { sites += word === F ? 'F' : 'W'; out += zero; i += 66 } else { out += hex.slice(i, i + 2); i += 2 }
  }
  return { hash: keccak256(`0x${out}`), sites }
}

/** One view of a contract; null when it has none (a revert), a PoolError on an RPC failure. */
async function viewOf(ctx, at, abi, fn, what) {
  try { return await ctx.read(at, abi, fn) } catch (e) {
    if (!isRevert(e)) throw rpcError(`reading ${what}`, e)
    return null
  }
}
const factoryOf = (ctx, router) => cached(ctx, `factory:${router}`, () => viewOf(ctx, router, GANGSWAP_ROUTER_ABI, 'factory', 'the GangSwap router'))

/**
 * The candidate routers whose factory() is `factory`. `all` false: a single candidate comes back as it is (verifyRouter reads
 * its factory() anyway and says what is wrong with it).
 */
async function routersFor(ctx, { factory, quoteSymbol }, all = true) {
  const list = candidates(netOf(ctx), quoteSymbol)
  if (!all && list.length < 2) return list
  let unread
  const seen = await Promise.all(list.map((c) => (isAddress(c.router) ? factoryOf(ctx, c.router).catch((e) => { unread = e; return null }) : null)))
  const fits = list.filter((_, i) => seen[i] && same(seen[i], factory))
  // a version's router that could not be read may be the one: never "this CLI knows none"
  if (!fits.length && unread) throw unread
  return fits
}

/** Every check of one candidate against the token's factory, once per ctx; a PoolError when it is not the router. */
const verifyRouter = (ctx, set, { router, builds, env }) => cached(ctx, `router:${set.factory}:${set.multiQuote ? 'multi' : set.quote}:${router}`, async () => {
  const net = netOf(ctx)
  const expectedWeth = set.multiQuote ? ctx.wbnb : set.quote
  const wethLabel = set.multiQuote ? 'WBNB' : `this token's ${set.quoteSymbol} quote`
  const bad = (why) => new PoolError(`the router address ${router} is not this token's GangSwapRouter (${why}): nothing is built`, {
    router, hint: env ? `unset ${ROUTER_ENV[net]} (a development setting), then ${UPDATE_CLI}` : UPDATE_CLI,
  })
  if (!isAddress(router)) throw bad('not a 0x address')
  let code
  try { code = await ctx.client.getCode({ address: router }) } catch (e) { throw rpcError('reading the GangSwap router', e) }
  if (!code || code === '0x') throw bad(`no contract at it on chain ${ctx.chainId}`)
  const [factory, weth, hash] = await Promise.all([
    factoryOf(ctx, router), viewOf(ctx, router, GANGSWAP_ROUTER_ABI, 'WETH', 'the GangSwap router'),
    viewOf(ctx, set.factory, FACTORY_ABI, 'INIT_CODE_PAIR_HASH', 'the GangSwap factory'),
  ])
  if (!factory || !same(factory, set.factory)) throw bad(`its factory() is ${factory ?? 'not readable'}, this token's GangSwap factory is ${set.factory}: another version's router, or none`)
  if (!weth || !same(weth, expectedWeth)) throw bad(`its WETH() is ${weth ?? 'not readable'}, not ${wethLabel}`)
  if (!hash) throw bad('the GangSwap factory gave no INIT_CODE_PAIR_HASH()')
  const n = countInitHash(code, hash)
  if (n !== 1) throw bad(`its code has the factory's pair init code hash ${n} times, not once`)
  const m = maskedRouter(code, set.factory, expectedWeth)
  const build = builds.filter((b) => b.version === set.version && b.codeHash === m.hash)
  if (!build.length) throw bad('its code is not a GangSwapRouter build this CLI knows')
  if (!build.some((b) => b.sites === m.sites)) throw bad(`its factory and ${set.multiQuote ? 'WBNB' : set.quoteSymbol} are not where the GangSwapRouter build has them`)
  return router
})

/**
 * For a create: what to say when no GangSwapRouter this run knows serves `migrator`'s version (checked as for a trade),
 * or when that could not be read; null when one does. Never refuses.
 */
export async function gangSwapRouterWarning(ctx, migrator, quote = ctx.wbnb) {
  const none = `this CLI version has no GangSwapRouter for this GangSwap version, so it could not trade the token after graduation: ${UPDATE_CLI} before creating, or check that another tool trades it`
  try {
    const set = await contractsOf(ctx, migrator, quote)
    let unread = null
    for (const c of await routersFor(ctx, set)) {
      try { await verifyRouter(ctx, set, c); return null } catch (e) {
        if (!(e instanceof PoolError)) throw e
        if (e.rpc) unread ??= e
      }
    }
    if (unread) throw unread
    return none
  } catch (e) {
    return `could not read whether this CLI version has a GangSwapRouter for this GangSwap version (${short(e)}): run it again before creating`
  }
}

/**
 * The factory, fees, migrator and boost reachable from every router this run knows on `testnet` / mainnet (best effort):
 * { addresses, unread } where unread names the routers some of whose contracts could not be read.
 */
export async function gangSwapKnownContracts(ctx, testnet) {
  const addresses = [], unread = []
  for (const router of new Set(gangSwapRouterAddresses(testnet).map((a) => a.toLowerCase()))) {
    try {
      if (!isAddress(router)) throw new Error('not an address')
      const factory = await askAddress(ctx, 'the GangSwap factory', router, GANGSWAP_ROUTER_ABI, 'factory')
      addresses.push(factory)
      const [fees, migrator] = await Promise.allSettled(['fees', 'migrator'].map((f) => askAddress(ctx, 'a GangSwap contract', factory, FACTORY_ABI, f)))
      if (fees.status === 'fulfilled') addresses.push(fees.value)
      if (migrator.status === 'fulfilled') {
        addresses.push(migrator.value)
        addresses.push(await askAddress(ctx, 'the GangSwap boost', migrator.value, MIGRATOR_ABI, 'boost'))
      }
      if (fees.status !== 'fulfilled' || migrator.status !== 'fulfilled') unread.push(router)
    } catch { unread.push(router) }
  }
  return { addresses, unread }
}

const checkPairFactory = (ctx, pair, set) => cached(ctx, `pair:${pair}:${set.factory}`, async () => {
  const factory = await askAddress(ctx, 'the GangSwap pair factory', pair, PAIR_ABI, 'factory')
  if (!same(factory, set.factory)) throw new PoolError(`the pair's factory (${factory}) does not match the token's GangSwap factory (${set.factory})`, { pair, factory })
})

/**
 * The GangSwapRouter for a trade of `token` in `pair`, or a PoolError: the known version (or the env's router) whose
 * factory() is the token's own factory, whose WETH() is the token's quote, whose bytecode has that factory's pair init
 * code hash exactly once and IS a known GangSwapRouter build with that factory and quote; and the factory's pair of the
 * token is the one the pad recorded. A router of another version is never used.
 */
export async function checkRouter(ctx, token, pair, quote = ctx.wbnb) {
  const net = netOf(ctx)
  if (!candidates(net, quoteSymbolOf(ctx, quote)).length) {
    throw new PoolError('no GangSwapRouter address for this network in this CLI version: this token trades on GangSwap only, and no other router is used for it', { hint: UPDATE_CLI })
  }
  const set = await gangSwapSet(ctx, token, quote)
  const fits = await routersFor(ctx, set, false)
  if (!fits.length) {
    throw new PoolError(`this CLI version knows no GangSwapRouter of this token's GangSwap version (GangSwapMigrator ${set.migrator}): nothing is built, and no other version's router is used for it`, { migrator: set.migrator, hint: UPDATE_CLI })
  }
  let router, failed
  for (const c of fits) {
    try { router = await verifyRouter(ctx, set, c); break } catch (e) {
      if (!(e instanceof PoolError)) throw e
      failed ??= e
    }
  }
  if (!router) throw failed
  let listed
  try { listed = await ctx.read(set.factory, FACTORY_ABI, 'getPair', [token, quote]) } catch (e) {
    if (!isRevert(e)) throw rpcError('reading the GangSwap factory', e)
    listed = null
  }
  if (isZero(pair) || isZero(listed) || !same(listed, pair)) {
    throw new PoolError(`the GangSwap factory's pair of this token (${listed ?? 'not readable'}) is not the pair the pad recorded (${pair ?? 'none'}): nothing is built`, { factory: set.factory, pair: pair ?? null })
  }
  await checkPairFactory(ctx, pair, set)
  return router
}

/** The pair's reserves: { rq, rt } effective, `real` quote that can be paid out, `virtual`, `feeAccrued` (raw wei). */
export async function pairState(ctx, token, pair) {
  try {
    const [[r0, r1], t0, real, virtual, feeAccrued] = await Promise.all([
      ctx.read(pair, PAIR_ABI, 'getReserves'), ctx.read(pair, PAIR_ABI, 'token0'), ctx.read(pair, PAIR_ABI, 'realQuoteReserve'),
      ctx.read(pair, PAIR_ABI, 'virtualReserve'), ctx.read(pair, PAIR_ABI, 'feeAccrued'),
    ])
    const [rt, rq] = same(t0, token) ? [r0, r1] : [r1, r0]
    return { rq: BigInt(rq), rt: BigInt(rt), real, virtual, feeAccrued }
  } catch (e) {
    if (!isRevert(e)) throw rpcError('reading the GangSwap pair', e)
    throw new PoolError('the pair on record does not answer as a GangSwap pair: nothing is built', { pair })
  }
}

/** GangSwapRouter's getAmountOut: the 1% fee on the input, effective reserves. */
export function amountOut(amountIn, reserveIn, reserveOut) {
  const net = amountIn * (BPS - FEE_BPS)
  return (net * reserveOut) / (reserveIn * BPS + net)
}
const pct = (num, den) => (den > 0n ? Number((num * 1_000_000n) / den) / 10_000 : null)

/** The price impact (the fee apart) and what the trade is of the real quote liquidity. `quoteSide`: wei of the quote in / out. */
function sizeOf(amountIn, reserveIn, quoteSide, s, feeOnInput = true) {
  const net = feeOnInput ? (amountIn * (BPS - FEE_BPS)) / BPS : amountIn
  return { priceImpactPct: pct(net, reserveIn + net), pctOfRealLiquidity: pct(quoteSide, s.real) }
}

const shownLiquidity = (s, sym) => {
  const unit = sym === 'WBNB' ? 'Bnb' : sym === 'GANG' ? 'Gang' : 'Quote'
  return {
    [`effective${unit}`]: formatUnits(s.rq, 18), effectiveTokens: formatUnits(s.rt, 18),
    [`real${unit}`]: formatUnits(s.real, 18), [`virtual${unit}`]: formatUnits(s.virtual, 18),
  }
}

const boostOf = (ctx, token, set) => cached(ctx, `boost:${set.boost}:${token}`, async () => {
  if (set.version === 'v3') {
    const [pair, lastStepAt, quoteIs0, , v, left] = await ctx.read(set.boost, BOOST_V3_ABI, 'boosts', [token])
    return [pair, lastStepAt, quoteIs0, v, left]
  }
  return ctx.read(set.boost, BOOST_ABI, 'boosts', [token])
})

function feeWindowOf(ctx, token, set) {
  return cached(ctx, `feeWindow:${token}`, async () => {
    const [closed, [pair, lastStepAt, , , left]] = await Promise.all([
      ctx.read(set.fees, GANGSWAP_FEES_ABI, 'windowClosed', [token]), boostOf(ctx, token, set),
    ])
    if (isZero(pair)) throw new PoolError('the boost has no record of this token')
    if (closed) return { state: 'closed', sharePct: 70 }
    const quoteSymbol = await gangSwapQuoteSymbol(ctx, set.quote)
    const closesAfter = lastStepAt + FEE_GRACE_SECONDS
    if (left > 0n || (await ctx.client.getBlock()).timestamp < closesAfter) {
      return { state: 'in-window', sharePct: 0, ...(left === 0n && { graceEndsAt: Number(closesAfter) }), note: `The pool claim pays 0 ${quoteSymbol} during the buy-back and its one-minute grace period. All fees go to the platform during this period.` }
    }
    return {
      state: 'awaiting-collection', sharePct: 0, graceEndsAt: Number(closesAfter),
      closeWindow: `gang creator-fee --token ${token} --close-window${netOf(ctx) === 'testnet' ? ' --testnet' : ''}`,
      note: `The first collection after the grace period closes the window and pays 0 ${quoteSymbol} to the creator. After it, the creator receives 70% of pool fees. Anyone can preview that collection with --close-window.`,
    }
  })
}

/** gang info / status: the pool, the scheduled buy-back and the warning. `c`: curveOf's. Never throws. */
export async function gangSwapView(ctx, token, c) {
  const quote = c.quote ?? ctx.wbnb
  const quoteSymbol = c.quoteSymbol || await gangSwapQuoteSymbol(ctx, quote)
  const base = { warning: PANCAKE_WARNING, ...(!same(quote, ctx.wbnb) && { quote: quoteSymbol, quoteAddress: quote }) }
  if (!c.graduated) {
    try {
      const migrator = await gangSwapMigratorOf(ctx, token)
      const { version } = gangSwapVersion(ctx, migrator, quote)
      return { graduatesTo: 'GangSwap', migrator, version, fee: feeRule(version, quoteSymbol), note: `on its curve; ${VENUE_LINE}, on the version fixed at create`, ...base }
    } catch (e) {
      return { graduatesTo: 'GangSwap', error: `could not read the token's GangSwap version (${e.message})`, retry: 'same command again', ...base }
    }
  }
  try {
    const set = await gangSwapSet(ctx, token, quote)
    await checkPairFactory(ctx, c.pair, set)
    const v2 = hasV2Rules(set.version)
    const [s, b] = await Promise.all([
      pairState(ctx, token, c.pair),
      boostOf(ctx, token, set).catch((e) => { throw rpcError('reading the scheduled buy-back', e) }),
    ])
    const [bPair, lastStepAt, , v, left] = b
    const spent = v - left
    const perStep = v / BOOST_STEPS
    const cap = (s.rq * BOOST_CAP_BPS) / BPS
    const [next, ready] = v2 && !isZero(bPair) ? await ctx.read(set.boost, BOOST_ABI, 'nextStep', [token]) : [cap < perStep ? cap : perStep, null]
    const feeWindow = v2 ? await feeWindowOf(ctx, token, set).catch((e) => ({ error: short(e) })) : null
    const net = netOf(ctx)
    // the router is beside the point here: one that can't be read leaves the rest as it is
    let routerUnread = null
    const fit = (await routersFor(ctx, set).catch((e) => { routerUnread = e.message; return [] }))[0]
    const router = fit?.env ? null : fit?.router
    const unit = set.quoteSymbol === 'WBNB' ? 'Bnb' : set.quoteSymbol === 'GANG' ? 'Gang' : 'Quote'
    return {
      pair: c.pair, migrator: set.migrator, version: set.version, factory: set.factory, fees: set.fees, router: router ?? null,
      ...(fit?.env && { routerFromEnv: fit.router, routerVerified: false, routerNote: `${ROUTER_ENV[net]} names this router; it is not verified here (gang buy / gang sell check its code before they build anything)` }),
      ...(routerUnread && { routerUnread }),
      ...(!fit && !routerUnread && { routerNote: `no GangSwapRouter of this token's GangSwap version in this CLI version: gang buy / gang sell need one; ${UPDATE_CLI}` }),
      poolFeePct: Number(FEE_BPS) / 100, fee: feeRule(set.version, quoteSymbol), ...(feeWindow && { feeWindow }),
      liquidity: { ...shownLiquidity(s, set.quoteSymbol), note: `prices follow the effective reserves (real + virtual); only the real ${unit === 'Bnb' ? 'BNB' : quoteSymbol} can be paid out` },
      buyBack: isZero(bPair) ? { error: 'the boost has no record of this token' } : {
        [`total${unit}`]: formatUnits(v, 18), [`spent${unit}`]: formatUnits(spent, 18), [`left${unit}`]: formatUnits(left, 18), finished: left === 0n,
        stepsPlanned: Number(BOOST_STEPS), stepCapPct: Number(BOOST_CAP_BPS) / 100,
        ...(v2 ? { stepsMaxApprox: 140, [`nextStep${unit}`]: formatUnits(next, 18), stepReady: ready } : { stepsDoneApprox: perStep > 0n ? Number((spent + perStep / 2n) / perStep) : 0 }),
        ...(left > 0n && next > 0n && { stepsLeftApprox: Number((left + next - 1n) / next) }),
        lastStepAt: Number(lastStepAt) ? new Date(Number(lastStepAt) * 1000).toISOString() : null,
        note: v2 ? 'Each step buys and burns tokens and books the pair’s fees to the platform. About 40 steps in quiet conditions, up to about 140.' : 'a fixed schedule set at graduation: each step buys the token from its pair and burns it',
      },
      ...base,
    }
  } catch (e) {
    return { pair: c.pair, error: `could not read the GangSwap pool (${e.message})`, retry: 'same command again', ...base }
  }
}

async function quoteOut(ctx, version, pair, amount, tokenIn, reserveIn, reserveOut) {
  if (version === 'v1') return amountOut(amount, reserveIn, reserveOut)
  try { return await ctx.read(pair, PAIR_ABI, 'getAmountOut', [amount, tokenIn]) } catch (e) {
    const why = swapReason(e)
    if (why) throw new PoolError(why.error, { pair, hint: why.hint })
    throw rpcError('quoting on the GangSwap pair', e)
  }
}

// A v2/v3 swap pays the seller's net output plus ceil(net / 99) in the quote from the real reserve.
const sellDebit = (version, out) => hasV2Rules(version) ? out + (out + 98n) / 99n : out

/** What selling `amount` on the pair pays now, from its effective reserves; null when it can't be read. */
export async function gangSwapSellQuote(ctx, token, pair, amount, quote = ctx.wbnb) {
  try {
    const set = await gangSwapSet(ctx, token, quote)
    await checkPairFactory(ctx, pair, set)
    const s = await pairState(ctx, token, pair)
    const out = await quoteOut(ctx, set.version, pair, amount, token, s.rt, s.rq)
    const debit = sellDebit(set.version, out)
    const v2 = hasV2Rules(set.version)
    if (v2 && debit > s.real) return null
    return { out, real: s.real, quotedWith: quotedWith(set.version, await gangSwapQuoteSymbol(ctx, quote)), ...(v2 && { debit }) }
  } catch { return null }
}

/** Buyer quote on the recorded pair, using the same route and fee as a trade. */
export async function gangSwapBuyQuote(ctx, token, pair, quote, amount) {
  const router = await checkRouter(ctx, token, pair, quote)
  const { version } = await gangSwapSet(ctx, token, quote)
  const quoteSymbol = await gangSwapQuoteSymbol(ctx, quote)
  const s = await pairState(ctx, token, pair)
  const out = await quoteOut(ctx, version, pair, amount, quote, s.rq, s.rt)
  return { out, router, quotedWith: quotedWith(version, quoteSymbol) }
}

// ---------------------------------------------------------------- creator fee of the pool

/** The creator's part of the pool fee: { fees, sharePct, collected, uncollected, claimable } raw; throws a PoolError. */
export async function gangSwapFeeOf(ctx, token, pair, quote = ctx.wbnb) {
  const set = await gangSwapSet(ctx, token, quote)
  const { fees, version } = set
  await checkPairFactory(ctx, pair, set)
  try {
    const [bps, collected, accrued, feeWindow] = await Promise.all([
      ctx.read(fees, GANGSWAP_FEES_ABI, 'CREATOR_BPS'), ctx.read(fees, GANGSWAP_FEES_ABI, 'creatorFeeOf', [token]), ctx.read(pair, PAIR_ABI, 'feeAccrued'),
      hasV2Rules(version) ? feeWindowOf(ctx, token, set) : null,
    ])
    const share = feeWindow && feeWindow.state !== 'closed' ? 0n : bps
    const uncollected = (accrued * share) / BPS
    return { fees, version, quoteSymbol: await gangSwapQuoteSymbol(ctx, quote), feeWindow, sharePct: Number(share) / 100, collected, uncollected, claimable: collected + uncollected }
  } catch (e) { throw rpcError('reading the GangSwap creator fee', e) }
}

/** It as info / status / creator-fee show it; { error } when it can't be read; null before graduation. */
export async function gangSwapFeeView(ctx, token, { graduated, pair, quote = ctx.wbnb }, net = '') {
  try {
    if (!graduated) {
      const { version } = gangSwapVersion(ctx, await gangSwapMigratorOf(ctx, token), quote)
      const quoteSymbol = await gangSwapQuoteSymbol(ctx, quote)
      return { version, claimable: '0', claimableRaw: '0', ...(!same(quote, ctx.wbnb) && { quote: quoteSymbol, quoteAddress: quote }), note: `Pool fees start at graduation. ${feeRule(version, quoteSymbol)}` }
    }
    const f = await gangSwapFeeOf(ctx, token, pair, quote)
    return {
      contract: f.fees, version: f.version, sharePct: f.sharePct, claimable: formatUnits(f.claimable, 18), claimableRaw: f.claimable.toString(),
      ...(f.feeWindow && { feeWindow: f.feeWindow }),
      collected: formatUnits(f.collected, 18), uncollected: formatUnits(f.uncollected, 18), quote: f.quoteSymbol, ...(!same(quote, ctx.wbnb) && { quoteAddress: quote }),
      ...(f.claimable > 0n && { claim: `gang creator-fee --token ${token}${net} --claim --part pool (the creator only)` }),
      note: `${feeRule(f.version, f.quoteSymbol)} A claim collects the pair's accrued fees first.`,
    }
  } catch (e) {
    return { error: `could not read the GangSwap creator fee (${e.message})`, retry: `gang creator-fee --token ${token}${net}` }
  }
}

// ---------------------------------------------------------------- trades

const testnetFlag = (ctx) => netOf(ctx) === 'testnet' ? ' --testnet' : ''

/** One PancakeSwap leg, using the same router, funding and slippage checks as a pool trade priced through a non-WBNB quote. */
export async function gangSwapQuoteConversion(ctx, { side, me, quote, token, amount, slippage }, io) {
  const symbol = await gangSwapQuoteSymbol(ctx, quote)
  const label = same(quote, GANG_QUOTE[netOf(ctx)]) ? 'GANG' : symbol
  const buying = side === 'buy'
  const result = await poolTrade(ctx, {
    side, token: quote, quote: ctx.wbnb, me, amount, slippage, payBnb: buying, toBnb: !buying, useQuoteSymbol: symbol,
  }, io)
  if (!result.success) return result
  const followUp = buying
    ? `gang buy --token ${token} --amount ${result.minTokensOut} --use-quote --from ${me} --slippage ${slippage}${testnetFlag(ctx)}${io.rawOnly ? ' --calldata' : ''}`
    : null
  return {
    ...result, kind: 'gangswap', quote: symbol, quoteAddress: quote,
    conversion: { targetToken: token, from: buying ? 'BNB' : symbol, to: buying ? symbol : 'BNB', venue: 'pancakeswap' },
    ...(followUp && {
      converts: `BNB→${label} only; does not buy ${token}`,
      ...(io.rawOnly ? { next: followUp } : { afterThisLands: followUp }),
      note: `${result.note}. After this swap lands, preview the token buy with the ${symbol} received. Re-running --pay-bnb previews another BNB-to-${label} swap.`,
    }),
  }
}

export const gangSwapBnbOutWarning = (sym = 'GANG') => `The sell pays ${sym}. Receiving BNB requires a separate --convert-quote step.`
export const GANG_BNB_OUT_WARNING = gangSwapBnbOutWarning('GANG')

export async function gangSwapBnbOut(ctx, token, quote, expect, me, slippage, rawOnly) {
  try {
    const sym = same(quote, GANG_QUOTE[netOf(ctx)]) ? 'GANG' : await gangSwapQuoteSymbol(ctx, quote)
    const out = await pancakeQuote(ctx, expect, [quote, ctx.wbnb])
    return {
      bnbConversion: {
        estimateBnb: formatUnits(out, 18),
        next: `gang sell --token ${token} --to-bnb --convert-quote --amount <${sym} received> --from ${me} --slippage ${slippage}${testnetFlag(ctx)}${rawOnly ? ' --calldata' : ''}`,
        note: `The sell pays ${sym}. After it lands, preview the separate PancakeSwap conversion using the actual ${sym} received.`,
      },
    }
  } catch (e) {
    return { bnbConversion: { error: short(e) } }
  }
}

function swapReason(e) {
  const decoded = revertData(e).map((data) => {
    try { return decodeErrorResult({ data }).args?.[0] } catch { return '' }
  }).join(' ')
  const text = `${decoded} ${e?.walk?.((x) => typeof x?.reason === 'string')?.reason ?? ''} ${e?.details ?? ''} ${short(e)}`
  const m = text.match(/GangSwap(?:V2)?(?:Router|Library)?: ([A-Z_]+)/)
  if (!m) return null
  const hint = {
    INSUFFICIENT_OUTPUT_AMOUNT: 'the price moved past --slippage; re-run to re-quote, or raise --slippage',
    EXPIRED: 'the tx landed after its deadline (30 min after the preview): re-run the command for a fresh one',
    NO_QUOTE_MOVEMENT: 'a GangSwap v2 swap must move the quote in or out of the pair',
    INVALID_TO: 'choose a recipient other than the pair or either of its tokens',
  }[m[1]]
  return { error: m[0], ...(hint && { hint }) }
}

/**
 * Build a trade on the token's GangSwap pair through GangSwapRouter. Returns the object the command prints, shaped as a
 * pool trade (step pool-buy / pool-sell).
 *  p: { side, token, pair, me, amount (decimal string; sell: null with all), all, slippage, payBnb (buy), toBnb (sell),
 *       base (fields every step carries), bond (sell, as poolTrade's) }
 *  io: { rawOnly, summarize, revertOf }
 */
export async function gangSwapTrade(ctx, p, io) {
  try {
    return await build(ctx, p, io)
  } catch (e) {
    if (!(e instanceof PoolError)) throw e
    return { success: false, ...(p.base || {}), step: `pool-${p.side}`, venue: 'gangswap', error: e.message, ...e.fields }
  }
}

async function build(ctx, p, { rawOnly, summarize, revertOf }) {
  const { side, token, pair, me, slippage, base = {} } = p
  const failOut = (o) => ({ success: false, ...base, venue: 'gangswap', ...o })
  const quote = p.quote ?? ctx.wbnb
  const router = await checkRouter(ctx, token, pair, quote)
  const { version, quoteSymbol: quoteKey } = await gangSwapSet(ctx, token, quote)
  const quoteSymbol = await gangSwapQuoteSymbol(ctx, quote)
  const unit = quoteKey === 'WBNB' ? 'BNB' : quoteSymbol
  if (quoteKey !== 'WBNB' && side === 'buy' && p.payBnb) {
    return gangSwapQuoteConversion(ctx, { side: 'buy', me, quote, token, amount: p.amount, slippage }, { rawOnly, summarize, revertOf })
  }
  const s = await pairState(ctx, token, pair)
  const deadline = routerDeadline()
  const large = (pctReal, side) => (pctReal === null ? { warning: `the pool holds no real ${unit} now: ${side === 'buy' ? 'what this buy pays in becomes all of it' : 'it can\'t pay this sell'}` }
    : pctReal >= LARGE_PCT ? { warning: `large against the pool's real liquidity (${formatUnits(s.real, 18)} ${unit}): this ${side} is ${pctReal}% of it; expect a big price move` } : {})
  let call, value = 0n, pull = null, fields, guard = null, floor
  if (side === 'buy') {
    const amountIn = parseUnits(p.amount, 18)
    if (amountIn === 0n) throw new PoolError(`--amount ${p.amount} rounds to 0 in ${unit}`)
    const expect = await quoteOut(ctx, version, pair, amountIn, quote, s.rq, s.rt)
    const minOut = minOf(expect, slippage)
    floor = minOut
    if (minOut === 0n) throw new PoolError('this buy would get 0 tokens: raise --amount')
    const path = [quote, token]
    if (p.payBnb) {
      const native = await ctx.client.getBalance({ address: me }).catch((e) => { throw rpcError('reading the BNB balance', e) })
      if (native < amountIn + GAS_RESERVE) {
        return failOut({
          step: 'pool-buy', error: 'not enough BNB for this buy (native BNB must also cover gas)',
          haveBnb: formatUnits(native, 18), needBnb: formatUnits(amountIn, 18), reserveForGas: formatUnits(GAS_RESERVE, 18), hint: `add --use-quote to pay from ${quoteSymbol} instead`,
        })
      }
      call = { functionName: 'swapExactETHForTokens', args: [minOut, path, me, deadline] }
      value = amountIn
    } else {
      call = { functionName: 'swapExactTokensForTokens', args: [amountIn, minOut, path, me, deadline] }
      pull = { token: quote, need: amountIn, sym: quoteSymbol, approveStep: 'approve-quote' }
    }
    const size = sizeOf(amountIn, s.rq, amountIn, s)
    fields = {
      step: 'pool-buy', venue: 'gangswap', via: 'gangswap-router', router, pair, function: call.functionName,
      // the amount the tx carries (--amount may have more decimals than 18)
      spend: formatUnits(amountIn, 18), payWith: p.payBnb ? 'BNB' : quoteSymbol, quote: quoteSymbol, path, poolFeePct: Number(FEE_BPS) / 100,
      expectTokens: formatUnits(expect, 18), minTokensOut: formatUnits(minOut, 18), slippagePct: slippage, deadline: Number(deadline),
      version, quotedWith: quotedWith(version, quoteSymbol), ...size, liquidity: shownLiquidity(s, quoteKey),
      ...large(size.pctOfRealLiquidity, 'buy'),
      note: `The tokens go straight to ${me}. minTokensOut is the fee-inclusive quote reduced by --slippage.`,
    }
  } else {
    const bal = await ctx.read(token, ERC20_ABI, 'balanceOf', [me]).catch((e) => { throw rpcError('reading the token balance', e) })
    if (bal === 0n) return failOut({ step: 'pool-sell', error: 'no balance to sell', wallet: me })
    const amount = p.all ? bal : parseUnits(p.amount, 18)
    if (amount === 0n) throw new PoolError(`--amount ${p.amount} rounds to 0 tokens`)
    if (amount > bal) return failOut({ step: 'pool-sell', error: 'amount exceeds balance', balance: formatUnits(bal, 18) })
    // GangBond and GangCallBond take no GangSwap token; checked as any pool sell all the same
    if (p.bond) {
      guard = await bondGuard(ctx, { token, me, amount, ...p.bond }, rawOnly, summarize)
      const callGuard = await callBondGuard(ctx, { token, me, amount, testnet: p.bond.testnet, breakBond: p.bond.breakCallBond })
      if (guard?.refuse || callGuard?.refuse) {
        return failOut({ step: 'pool-sell', wallet: me, ...(guard?.refuse ?? callGuard.refuse), ...(guard?.refuse && callGuard?.refuse && { callBond: callGuard.refuse }) })
      }
      if (guard?.settleStep) return guard.settleStep
      if (callGuard?.info) guard = { ...guard, info: { ...guard?.info, ...callGuard.info } }
    }
    const expect = await quoteOut(ctx, version, pair, amount, token, s.rt, s.rq)
    const minOut = minOf(expect, slippage)
    floor = minOut
    if (minOut === 0n) throw new PoolError('this sell would pay 0: raise --amount')
    const debit = sellDebit(version, expect)
    const v2 = hasV2Rules(version)
    if (debit > s.real) {
      return failOut({ step: 'pool-sell', error: `this sell requires ${formatUnits(debit, 18)} ${unit}${v2 ? ` including the ${quoteSymbol} fee` : ''}, more than the pool's real liquidity (${formatUnits(s.real, 18)} ${unit}): it can't be paid, so nothing is built`, liquidity: shownLiquidity(s, quoteKey) })
    }
    const path = [token, quote]
    const convertToBnb = p.toBnb && quoteKey !== 'WBNB'
    const receiveLabel = quoteKey === 'GANG' ? 'GANG' : quoteSymbol
    call = { functionName: p.toBnb && quoteKey === 'WBNB' ? 'swapExactTokensForETH' : 'swapExactTokensForTokens', args: [amount, minOut, path, me, deadline] }
    pull = { token, need: amount, sym: null, approveStep: 'approve' }
    const size = sizeOf(amount, s.rt, debit, s, version === 'v1')
    const sizeWarning = large(size.pctOfRealLiquidity, 'sell')
    fields = {
      step: 'pool-sell', venue: 'gangswap', via: 'gangswap-router', router, pair, function: call.functionName,
      amount: formatUnits(amount, 18), receive: p.toBnb ? (convertToBnb ? receiveLabel : 'BNB') : quoteSymbol, quote: quoteSymbol, path, poolFeePct: Number(FEE_BPS) / 100,
      expectOut: formatUnits(expect, 18), minOut: formatUnits(minOut, 18), slippagePct: slippage, deadline: Number(deadline),
      version, quotedWith: quotedWith(version, quoteSymbol), ...size, liquidity: shownLiquidity(s, quoteKey), ...guard?.info,
      ...(v2 && { poolQuoteOut: formatUnits(debit, 18), poolFeeQuote: formatUnits(debit - expect, 18) }),
      ...sizeWarning,
      ...(convertToBnb && {
        warning: [gangSwapBnbOutWarning(receiveLabel), sizeWarning.warning].filter(Boolean).join(' '),
        ...await gangSwapBnbOut(ctx, token, quote, expect, me, slippage, rawOnly),
      }),
      note: `minOut is the fee-inclusive quote reduced by --slippage. The pool can only pay out its real ${unit}.`,
    }
  }
  const swap = { from: me, to: router, data: encodeFunctionData({ abi: GANGSWAP_ROUTER_ABI, ...call }), value }
  const pre = pull ? await fundingOf(ctx, { me, ...pull, spender: router }) : { steps: [] }
  if (pre.error) return failOut({ step: fields.step, ...pre.error })
  const extra = { chainId: Number(ctx.chainId), token, ...base, ...(!same(quote, ctx.wbnb) && { quote: quoteSymbol, quoteAddress: quote }) }

  if (pre.steps.length) {
    if (rawOnly) {
      const steps = [...pre.steps.map((x) => ({ ...x.meta, tx: rawTx(ctx, x.tx) })), { step: fields.step, function: fields.function, tx: rawTx(ctx, { ...swap, gas: GAS_FLOOR }) }]
      return {
        success: true, ...extra, ...fields, step: steps[0].step, steps, tx: steps[0].tx,
        note: `send the ${steps.length} txs in steps[] in order (tx = the first); the ${fields.step} is not simulated until the ${steps.slice(0, -1).map((x) => x.step).join(' / ')} is mined. ${fields.note}`,
      }
    }
    const first = pre.steps[0]
    return step(ctx, first.tx, {
      ...extra, venue: 'gangswap', version, ...first.meta, next: fields.step, ...(fields.warning && { warning: fields.warning }),
      ...(fields.bnbConversion && { receive: fields.receive, bnbConversion: fields.bnbConversion }),
      then: { function: fields.function, ...(side === 'buy' ? { spend: fields.spend, minTokensOut: fields.minTokensOut } : { amount: fields.amount, minOut: fields.minOut }) },
      note: `${first.meta.note ? `${first.meta.note}. ` : ''}after executing, re-run the same command for the ${pre.steps.length > 1 ? 'next step' : fields.step}`,
    }, false, summarize)
  }
  // eth_call the swap: a revert names the reason and builds no preview
  const reverted = (e) => failOut({
    ...extra, ...fields, reverted: true, ...(swapReason(e) || revertOf(e) || { error: short(e) }),
    ...(rawOnly && { doNotSend: true, unsentTxForInspection: rawTx(ctx, swap), txNote: 'DO NOT SEND: the simulation reverted; shown for inspection only' }),
  })
  let data
  try {
    ({ data } = await ctx.client.call({ account: me, to: swap.to, data: swap.data, value: swap.value }))
  } catch (e) {
    if (!isRevert(e) && !isMissingFunction(e)) throw rpcError('simulating the trade', e)
    return reverted(e)
  }
  // what the router says it paid: anything else than a swap's answer of at least the minimum builds nothing
  let got
  try {
    const amounts = decodeFunctionResult({ abi: GANGSWAP_ROUTER_ABI, functionName: call.functionName, data })
    got = amounts.length === 2 ? amounts[1] : null
  } catch { got = null }
  if (got === null || got < floor) {
    return failOut({
      ...extra, ...fields, error: got === null ? 'the simulated trade did not answer as a GangSwapRouter swap: nothing is built' : `the simulated trade pays ${formatUnits(got, 18)}, less than the minimum: nothing is built`,
      ...(rawOnly && { doNotSend: true, unsentTxForInspection: rawTx(ctx, swap), txNote: 'DO NOT SEND: the simulation did not pay the minimum; shown for inspection only' }),
    })
  }
  try { swap.gas = await roomyGas(ctx, swap, GAS_FLOOR) } catch (e) { return reverted(e) }
  return step(ctx, swap, { ...extra, ...fields, gasLimit: swap.gas.toString() }, rawOnly, summarize)
}

/** Revert names of the fees contract, for creatorfee.js. */
export const feesRevertOf = (e, hints) => revertIn(e, [GANGSWAP_FEES_ABI], hints)
