import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createPublicClient, parseAbi, formatUnits, encodeFunctionData, isAddress, zeroAddress } from 'viem'
import { DIR } from './notes.js'
import { creatorFeeShareOf, gradTiersOf, padNets, NOT_ON_MAINNET, rpcTransport } from './gangpad.js'
import { bondAddress, BOND_ABI } from './bond.js'
import { walletFor } from './fair.js'
import { fundingStep, parseAmount, parseIntIn, step } from './steps.js'
import { buybackBpsOf, FACTORY_ABI, notDeployed, simulateCall, SPLITTER_ABI, splitterFactoryAddress, splitterOf } from './buyback.js'
import { parsePromote, poolFactoryAddress, poolNotDeployed, poolOf, POOL_ABI, POOL_FACTORY_ABI, PROMOTE_PAD_ABI, revertOf as promoteRevertOf, simulatePool, wantsPoolModule } from './promote.js'
import { parseSplitSpec, simulateSplit, SPLIT_ABI, SPLIT_FACTORY_ABI, splitFactoryAddress, splitLine, splitNotDeployed, splitOf } from './split.js'
import { LP_ABI, LP_FACTORY_ABI, lpBpsOf, lpFactoryAddress, lpNotDeployed, lpOf, simulateLp } from './lp.js'
import { claimCmd, notThroughModule } from './creatorfee.js'
import { COMBO_ABI, COMBO_FACTORY_ABI, comboFactoryAddress, comboLine, comboNotDeployed, comboOf, comboParts, parseComboSpec, PERMANENT_NOTE, simulateCombo } from './combo.js'
import { FLOOR_ABI, FLOOR_FACTORY_ABI, FLOOR_NOTE, floorFactoryAddress, floorLine, floorNotDeployed, floorOf, floorShown, OTHER_ASSETS_NOTE as FLOOR_OTHER_ASSETS_NOTE, parseFloorSpec, PERMANENT_NOTE as FLOOR_PERMANENT_NOTE, simulateFloor, treasuryShare } from './floor.js'
import { mineToken } from './vanity.js'
import { gradLaunchCheck, parseGradReward } from './gradreward.js'
import { AGENT_WINDOW_ABI, agentWindowSupport, parseAgentWindow } from './agentwindow.js'
import { missingRead } from './base.js'
import { parseVenue, venueRefusal } from './venue.js'
import { CD_ALONE, CD_FLAGS, COUNTDOWN_ABI, COUNTDOWN_FACTORY_ABI, countdownConfig, countdownCreateView, countdownFactoryAddress, countdownNotLive, countdownRaw, countdownShown, formatCountdown, parseCountdownSpec, sameConfig, simulateCountdown } from './countdown.js'
import { CLAIM_ABI, CLAIM_FACTORY_ABI, CLAIM_FLAGS, claimFactoryAddress, claimNotDeployed, claimOf, parseClaimSpec, simulateClaim } from './claimbounty.js'
import { CAPPED_ABI, CAPPED_FACTORY_ABI, cappedFactoryAddress, cappedLine, cappedNotDeployed, cappedOf, cappedParts, capUnits, capVolume, COVERAGE_NOTE, OTHER_ASSETS_NOTE, parseCappedSpec, PERMANENT_NOTE as CAPPED_PERMANENT_NOTE, quoteUnits, simulateCapped, splitPcts } from './capped.js'

/**
 * One command for a launch: `gang create … [--buyback <pct>] [--dev-buy <quote> [--bond <quote> [--bond-hold <tokens|N%|all>]
 * --bond-days <7-90>]]` (V3) and `gang fair create … [--shares <n>] --bond <quote> [--bond-hold …] --bond-days <7-90>` (打新: the dev buys its
 * shares in the create itself). Each run builds the next tx, as every other multi-step command does (wrap / approve
 * steps in between): run it, execute, run the same command again.
 *
 * Progress comes from the chain, not from what was executed: a plan file keeps the wallet, the name / symbol and the
 * pad's token count before the create, and each run looks for a token this wallet created with that symbol since then
 * (none yet → the create; found and the dev holds none → the V3 dev buy; holds some and no bond → the bond; else done).
 * The plan is written only once the create preview succeeds, and a run that finds no token never builds a second
 * create on its own (the first may still be landing): `--restart` does. The plan keeps the token once found (no rescan
 * on later runs) and is marked done at the end: a done launch only reports, even if the dev's balance or the bond
 * changed since (no second buy, bond or create) — for 7 days, then the plan expires.
 * --buyback (V3, taxed): before the create, GangBuybackSplitterFactory clones the dev's splitter at
 * predict(dev, salt), with a fresh salt per plan kept in it (so the address is known before the clone and never another
 * launch's), the create names it as the recipient, and a bind step follows the create. A launch keeps the mode it began
 * with: adding --buyback after the create (or dropping it before) is refused rather than starting over.
 * --buyback-to <addr> names where the dev's part goes (default: the dev); the dev can change it later at once.
 * --split <addr>:<pct>[,…] (V3, taxed): the same three steps with GangSplitModuleFactory — the dev's split module (fixed
 * payees and shares, split-v1) is cloned at predict(dev, salt), named as the recipient, then bound. The plan keeps which
 * module it cloned (`module: 'split'`; a plan without it is a --buyback one), and a re-run with other payees or shares is
 * refused rather than starting over.
 * --lp <pct> [--lp-to <addr>] (V3, taxed): the same three steps with GangLiquiditySplitterFactory — the dev's LP splitter
 * (lp-burn-v1: --lp % of the recipient's part added to the pair as liquidity, the LP to 0xdead) is cloned at
 * predict(dev, salt), named as the recipient, then bound (`module: 'lp'` in the plan). A launch keeps the ratio and payee
 * it began with. --recipient goes with none of them (each sets the recipient).
 * More than one of --buyback, --lp, --split (taxed V3): the same three steps with GangComboSplitterFactory — the dev's
 * combined recipient (combo-v1: --buyback % of the recipient's part bought back and burned, --lp % added as liquidity, the
 * rest pushed to the --split payees, or to the dev alone without --split) is cloned at predict(dev, salt), named as the
 * recipient, then bound (`module: 'combo'`). Everything in it is fixed for good, so a re-run with other ratios or payees
 * is refused rather than starting over. --buyback-to / --lp-to don't apply (the payees are --split's).
 * --tax-cap <amount> [--tax-cap-share <pct>] [--split …] [--after-cap buyback:<pct>,lp:<pct>] (taxed V3): the same three steps with
 * GangCappedSplitterFactory — the dev's capped recipient (capped-v1: --tax-cap-share % of the recipient's part to the --split
 * payees, or to the dev alone, until they have been credited --tax-cap of the launch's quote in all; the rest, and after the
 * cap all of it, bought back and burned / added as liquidity as --after-cap says) is cloned at predict(dev, salt) with the
 * launch's quote as its capQuote, named as the recipient, then bound (`module: 'capped'`). Fixed for good like combo;
 * --buyback / --lp / --buyback-to / --lp-to / --recipient don't go with it.
 */

// the dev's recipient modules by flag, as the creator-fee note names them
const MODULE_NAMES = { buyback: 'buy-back splitter', split: 'split module', lp: 'LP splitter', combo: 'combined recipient', capped: 'capped recipient', floor: 'floor module', claim: 'claim bounty module', countdown: 'countdown reward module', promote: 'promoter pool module' }
/**
 * The modules cloned for ONE token address before the token exists (floor-v1, countdown-v1, claim-burn-v1): the plan keeps that address,
 * the salt and the metadata under the module's own key, and the create reuses them.
 */
const PINNED = { floor: 'floor module', countdown: 'countdown reward module', claim: 'claim bounty module' }
const pinnedOf = (p) => (p?.module === 'floor' ? p.floor : p?.module === 'countdown' ? p.countdown : p?.module === 'claim' ? p.claim : null) ?? null
const LAUNCH_DIR = process.env.GANG_LAUNCH_DIR || join(dirname(DIR), 'launch')
const TTL_MS = 7 * 24 * 3600_000
const PAD_ABI = parseAbi([
  'function tokenCount() view returns (uint256)',
  'function allTokens(uint256) view returns (address)',
  'function kindOf(address token) view returns (uint8)',
  'function curves(address token) view returns (address creator, address quote, uint128 realQuote, uint128 sold, uint128 gradAmt, uint128 virtualQuote, bool graduated, uint16 buyTaxBps, uint16 sellTaxBps, uint16 dividendBps, address pair, address refPair)',
  'function sales(address token) view returns (address creator, uint64 progressAt, uint16 capShares, uint16 holdBps, address quote, uint16 sold, bool launched, uint16 mintFeeBps, uint16 exitFeeBps, address gate, uint128 sharePrice, address pair, address refPool, uint16 markSold)',
  'function PLATFORM_TAX_BPS() view returns (uint256)',
])
const ERC20_ABI = parseAbi(['function balanceOf(address) view returns (uint256)', 'function symbol() view returns (string)'])
const FLOOR_PAD_ABI = parseAbi(['function taxHandler() view returns (address)'])
/** Flags only the chain reads; everything else goes to the step's own command. */
/** GANG on BSC mainnet: a quote gang.fun trusts besides WBNB and the pad's QuoteRegistry. */
const MAINNET_GANG_TOKEN = '0x0c6302401aa5325c2e36f170f52c00b1d220b405'
const REGISTRY_ABI = parseAbi(['function quoteRegistry() view returns (address)', 'function isQuoted(address quote) view returns (bool)'])

/**
 * --buyback only over a quote gang.fun trusts (WBNB, GANG, or listed in the pad's QuoteRegistry): a splitter prices each
 * buy-back chunk on what it sends, so a quote that taxes transfers into pairs fails the pair's K check on every chunk
 * and the buy-back part is stuck for good (GangBond re-review L-1, 2026-10-29; splitter v3 has the same pricing).
 * --split takes the same quotes: a quote that calls the receiver back on transfer would let one payee make every split
 * run out of gas, and the keeper splits only these quotes anyway (split spec §2.4).
 * --lp takes the same quotes: the keeper adds liquidity only over these, and an unlisted quote may tax or block the
 * transfers into the pair every chunk makes. A combined recipient (several of them) takes the same quotes for all reasons.
 * null when trusted; otherwise the failure to report.
 */
const UNTRUSTED = {
  buyback: {
    why: '--buyback needs WBNB, GANG or a quote listed in the pad\'s QuoteRegistry: the buy-back splitter cannot buy back with a quote that taxes transfers into the pair, and an unlisted quote may do that',
    hint: 'drop --quote (WBNB), use a listed quote, or launch without --buyback',
  },
  split: {
    why: '--split needs WBNB, GANG or a quote listed in the pad\'s QuoteRegistry: the keeper splits only those quotes, and an unlisted quote may call the receiver back on transfer, letting one payee make every split run out of gas',
    hint: 'drop --quote (WBNB), use a listed quote, or launch without --split',
  },
  lp: {
    why: '--lp needs WBNB, GANG or a quote listed in the pad\'s QuoteRegistry: the keeper adds liquidity only over those quotes, and an unlisted quote may tax or block the transfers into the pair every chunk makes',
    hint: 'drop --quote (WBNB), use a listed quote, or launch without --lp',
  },
  promote: {
    why: '--promote on a taxed token makes the recipient a promoter pool module, which needs WBNB, GANG or a quote listed in the pad\'s QuoteRegistry: its escrow counts on the quote arriving in full, and the keeper splits only those quotes',
    hint: 'drop --quote (WBNB), use a listed quote, or name a recipient with --recipient (the share then stays on the curve)',
  },
  combo: {
    why: 'a combined recipient (more than one of --buyback / --lp / --split) needs WBNB, GANG or a quote listed in the pad\'s QuoteRegistry: its buy-backs and liquidity adds price on what the pair receives (a quote that taxes transfers into the pair fails every chunk), the keeper serves only those quotes, and an unlisted quote may call a payee back on transfer',
    hint: 'drop --quote (WBNB), use a listed quote, or launch without --buyback / --lp / --split',
  },
  capped: {
    why: '--tax-cap (a capped recipient) needs WBNB, GANG or a quote listed in the pad\'s QuoteRegistry: its buy-backs and liquidity adds price on what the pair receives (a quote that taxes transfers into the pair fails every chunk), the keeper serves only those quotes, and an unlisted quote may call a payee back on transfer',
    hint: 'drop --quote (WBNB), use a listed quote, or launch without --tax-cap',
  },
  countdown: {
    why: '--countdown-reward (a countdown reward module) needs WBNB, GANG or a quote listed in the pad\'s QuoteRegistry: its pool counts on the quote arriving and leaving in full, and the keeper serves only those quotes',
    hint: 'drop --quote (WBNB), use a listed quote, or launch without --countdown-reward',
  },
  floor: {
    why: '--floor (a floor module) needs WBNB, GANG or a quote listed in the pad\'s QuoteRegistry: its treasury counts on the quote arriving and leaving in full, the keeper serves only those quotes, and an unlisted quote may call a payee back on transfer',
    hint: 'drop --quote (WBNB), use a listed quote, or launch without --floor',
  },
  claim: {
    why: '--claim-platform / --claim-target (claim-burn-v1) needs WBNB, GANG or a quote listed in the pad\'s QuoteRegistry so the keeper can serve it and expire buy-backs work cleanly',
    hint: 'drop --quote (WBNB), use a listed quote, or launch without --claim-platform / --claim-target',
  },
}
export async function untrustedBuybackQuote(read, net, quote, mode = 'buyback') {
  if (!isAddress(quote ?? '')) return { error: '--quote must be a 0x address', got: quote ?? null }
  const q = quote.toLowerCase()
  if (q === String(net.wbnb).toLowerCase() || (String(net.chainId) === '56' && q === MAINNET_GANG_TOKEN)) return null
  const registry = await read(net.pad, REGISTRY_ABI, 'quoteRegistry').catch(() => null)
  const listed = registry === null ? null
    : registry === zeroAddress ? false
      : await read(registry, REGISTRY_ABI, 'isQuoted', [quote]).catch(() => null)
  if (listed) return null
  return {
    error: listed === null
      ? `could not read the pad's QuoteRegistry to check the ${{ combo: '--buyback / --lp / --split', capped: '--tax-cap', floor: '--floor', claim: '--claim-platform', countdown: '--countdown-reward', promote: '--promote' }[mode] ?? `--${mode}`} quote: try again`
      : UNTRUSTED[mode].why,
    quote, hint: UNTRUSTED[mode].hint,
  }
}

export const LAUNCH_FLAGS = ['dev-buy', 'bond', 'bond-hold', 'bond-days', 'buyback', 'buyback-to', 'split', 'lp', 'lp-to', 'tax-cap', 'tax-cap-share', 'after-cap', 'floor', 'redeem-fee', 'countdown-reward', ...CD_FLAGS, ...CLAIM_FLAGS, 'restart']
const NOTE_FLAGS = ['note', 'conf', 'reveal-after']
/** `gang fair create --dev-buy`, with or without --bond (index.js stops the lone flag, runLaunch the chained one). */
/** --tax-cap-share / --after-cap without --tax-cap (index.js stops the lone flags, runLaunch the chained ones). */
export const TAX_CAP_ALONE = '--tax-cap-share / --after-cap go with --tax-cap <amount>: they set what the capped recipient pays its payees and sets aside'
/** --redeem-fee without --floor. */
export const REDEEM_FEE_ALONE = '--redeem-fee goes with --floor: it is the % of each redemption that stays in the floor module\'s treasury'
export const FAIR_DEV_BUY = 'a 打新 dev buys its shares in the create itself: use --shares <n> (not --dev-buy)'

/** The run asks for a chained launch (`kind` 'v3' | 'fair'). */
export const isLaunch = (kind, flag, opt = () => undefined) => flag('bond') || flag('buyback') || flag('split') || flag('lp') || (kind === 'v3' && (flag('dev-buy') || flag('tax-cap') || flag('floor') || flag('countdown-reward') || flag('claim-platform') || flag('claim-target'))) || wantsPoolModule(kind, flag, opt)
/** The recipient modules a launch can clone (their flags): one alone clones its own module, several a combined one. */
const MODULE_FLAGS = ['buyback', 'split', 'lp']
/** How a module's flags read in a message. */
const MOD_FLAG = { buyback: '--buyback', split: '--split', lp: '--lp', combo: 'more than one of --buyback / --lp / --split', capped: '--tax-cap', floor: '--floor', claim: '--claim-platform / --claim-target', countdown: '--countdown-reward', promote: '--promote on a taxed token' }

/** "a 30-minute agent window" / "no agent window". */
const windowWords = (m) => (m ? `a ${m}-minute agent window` : 'no agent window')

const planPath = (key) => join(LAUNCH_DIR, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`)

function readPlan(key) {
  try {
    const p = JSON.parse(readFileSync(planPath(key), 'utf8'))
    return p.createdAt > Date.now() - TTL_MS ? p : null
  } catch { return null }
}

function writePlan(key, plan) {
  mkdirSync(LAUNCH_DIR, { recursive: true, mode: 0o700 })
  for (const name of readdirSync(LAUNCH_DIR)) {
    const f = join(LAUNCH_DIR, name)
    try { if (Date.now() - statSync(f).mtimeMs > TTL_MS) unlinkSync(f) } catch { /* gone */ }
  }
  const p = planPath(key)
  writeFileSync(`${p}.${process.pid}.tmp`, JSON.stringify({ ...plan, createdAt: Date.now() }), { mode: 0o600 })
  renameSync(`${p}.${process.pid}.tmp`, p)
}

/** An argv reader over `base` (the real one) with `over` replacing / adding flags; a value of undefined drops one. */
function argsWith(base, over, drop = []) {
  const has = (n) => (n in over ? over[n] !== undefined : !drop.includes(n) && base.flag(n))
  return {
    flag: has,
    opt: (n, def) => (n in over ? (over[n] === undefined ? def : String(over[n])) : drop.includes(n) ? def : base.opt(n, def)),
  }
}

/**
 * Entry. `kind` 'v3' | 'fair'. deps: { io (index.js PAD_IO: opt, flag, out, fail, …), runV3, runFair, runBond, padNotes }.
 */
export async function runLaunch(kind, { io, runV3, runFair, runBond, padNotes }) {
  const { opt, flag, out, fail } = io
  const testnet = flag('testnet')
  const net = padNets(kind)[testnet ? 'testnet' : 'mainnet']
  if (!net.pad) return fail(NOT_ON_MAINNET)
  const name = opt('name'), symbol = opt('symbol')
  if (!name || !symbol) fail('--name and --symbol are required')
  // a GangSwap token takes no chained launch (said before any read or clone)
  const venue = venueRefusal({ opt, flag, testnet, fair: kind === 'fair' })
  if (venue) return fail(venue.error, 'got' in venue ? { got: venue.got } : {})
  if (parseVenue(opt, flag).venue === 'gangswap') return fail(`--venue gangswap is a plain create: ${kind === 'fair' ? 'drop --fair' : 'no launch in one command'}`)
  if (flag('follow')) fail('--follow does not apply to a launch')
  if (kind === 'fair' && flag('dev-buy')) fail(FAIR_DEV_BUY)
  if (kind === 'fair' && flag('buyback')) fail('--buyback is for V3 tokens: it makes the tax recipient a buy-back splitter, and a 打新 token has no recipient')
  if (kind === 'fair' && flag('split')) fail('--split is for V3 tokens: it makes the tax recipient a split module, and a 打新 token has no recipient')
  if (kind === 'fair' && flag('lp')) fail('--lp is for V3 tokens: it makes the tax recipient an LP splitter, and a 打新 token has no recipient')
  const mods = MODULE_FLAGS.filter((f) => flag(f))
  // --tax-cap: the capped recipient (GangCappedSplitter) of a V3 launch
  if (kind === 'fair') {
    const f = ['tax-cap', 'tax-cap-share', 'after-cap'].find((x) => flag(x))
    if (f) fail(`--${f} is for V3 tokens: it makes the tax recipient a capped recipient, and a 打新 token has no recipient`)
  }
  if (kind === 'fair') {
    const f = ['floor', 'redeem-fee'].find((x) => flag(x))
    if (f) fail(`--${f} is for V3 tokens: it makes the tax recipient a floor module, and a 打新 token has no recipient`)
  }
  if (kind === 'fair') {
    const f = ['countdown-reward', ...CD_FLAGS].find((x) => flag(x))
    if (f) fail(`--${f} is for V3 tokens: it makes the tax recipient a countdown reward module, and a 打新 token has no recipient`)
  }
  if (kind === 'fair') {
    const f = CLAIM_FLAGS.find((x) => flag(x))
    if (f) fail(`--${f} is for V3 tokens: it makes the tax recipient a claim bounty module, and a 打新 token has no recipient`)
  }
  // --claim-platform / --claim-target: GangClaimModule (claim-burn-v1)
  const claiming = kind === 'v3' && (flag('claim-platform') || flag('claim-target'))
  if (!claiming) {
    const f = ['claim-days', 'claim-creator-bps', 'claim-payee'].find((x) => flag(x))
    if (f) fail(`--${f} goes with --claim-platform <x|github|square> --claim-target <handle>`)
  }
  if (claiming) {
    if (!flag('claim-platform') || !flag('claim-target')) {
      fail('--claim-platform and --claim-target must be given together (e.g. --claim-platform github --claim-target openclaw/openclaw)')
    }
    const other = ['floor', 'redeem-fee', 'countdown-reward', ...CD_FLAGS, 'buyback', 'buyback-to', 'lp', 'lp-to', 'split', 'tax-cap', 'tax-cap-share', 'after-cap', 'recipient', 'vault'].find((x) => flag(x))
    if (other) fail(`--${other} does not go with --claim-platform / --claim-target: a token has one tax recipient, and the claim bounty module takes it`)
  }
  // --countdown-reward: the countdown reward module (GangCountdownReward) of a V3 launch: the token's one recipient slot
  const countdown = kind === 'v3' && flag('countdown-reward')
  if (!countdown) {
    const f = CD_FLAGS.find((x) => flag(x))
    if (f) fail(`--${f}: ${CD_ALONE}`)
  }
  if (countdown) {
    const other = ['floor', 'redeem-fee', 'buyback', 'buyback-to', 'lp', 'lp-to', 'split', 'tax-cap', 'tax-cap-share', 'after-cap', 'recipient', 'vault'].find((x) => flag(x))
    if (other) fail(`--${other} does not go with --countdown-reward: a token has one tax recipient, and the countdown reward module takes it (the recipient's part of the pool tax becomes the buyers' reward pool)`)
  }
  // --floor: the floor module (GangFloorModule) of a V3 launch; with it, --tax-cap / --tax-cap-share / --split name its
  // payees and their cap instead of a capped recipient's
  const floor = kind === 'v3' && flag('floor')
  if (!floor && flag('redeem-fee')) fail(REDEEM_FEE_ALONE)
  const capped = kind === 'v3' && flag('tax-cap') && !floor
  if (!capped && !floor && (flag('tax-cap-share') || flag('after-cap'))) fail(TAX_CAP_ALONE)
  // more than one: one combined recipient (GangComboSplitter) does them all; with --tax-cap or --floor, --split names the payees
  const combo = !capped && !floor && mods.length > 1

  // everything checked before the create, so a launch never stops half way on a bad flag
  const devBuy = kind === 'v3' && flag('dev-buy') ? parseAmount(fail, 'dev-buy', opt('dev-buy')) : null
  const bonding = flag('bond')
  if (!bonding && (flag('bond-hold') || flag('bond-days'))) fail('--bond-hold / --bond-days go with --bond <quote>')
  let bond = null
  if (bonding) {
    if (flag('cover')) fail('--cover needs the PancakeSwap pair: a launch bonds before it, so give --bond <quote>')
    if (kind === 'v3' && !devBuy) fail('a V3 launch with --bond needs --dev-buy <quote>: the creator holds nothing until it buys on the curve')
    if (!bondAddress(testnet)) fail(`GangBond is not deployed on ${testnet ? 'the BSC testnet' : 'BSC mainnet'} in this CLI version: drop --bond (and --bond-hold / --bond-days), or add --testnet`)
    const hold = String(opt('bond-hold', 'all')).trim()
    if (!(hold === 'all' || /^(\d+(\.\d*)?|\.\d+)%?$/.test(hold)) || /^0*(\.0*)?%?$/.test(hold)) {
      fail('--bond-hold must be all (everything the dev holds), a token amount, or N% of the supply', { got: opt('bond-hold') })
    }
    bond = { amount: parseAmount(fail, 'bond', opt('bond')), hold, days: parseIntIn(fail, 'bond-days', opt('bond-days'), 7, 90) }
  }

  // several of --buyback / --lp / --split: a taxed V3 token whose recipient is the dev's combined recipient
  let comboFactory = null
  if (combo) {
    const names = mods.map((f) => `--${f}`).join(' + ')
    comboFactory = comboFactoryAddress(testnet)
    if (!comboFactory) fail(comboNotDeployed(testnet), { flags: mods.map((f) => `--${f}`) })
    for (const to of ['buyback-to', 'lp-to']) {
      if (flag(to)) fail(`--${to} does not apply to a combined recipient (${names}): the part not bought back or added goes to the payees — name them with --split self:<pct>,<addr>:<pct>,… (shares of that rest; without --split it all goes to you)`)
    }
    const zero = (f) => /^0+(\.0+)?$/.test(opt(f) ?? '')
    if (!flag('buy-tax') || !flag('sell-tax') || (zero('buy-tax') && zero('sell-tax'))) {
      fail(`${names} needs a taxed token: add --buy-tax and --sell-tax (each 1–5, in %); the combined recipient is paid from the tax`)
    }
    if (flag('recipient')) fail(`${names} makes the recipient your combined recipient: leave --recipient out`)
    if (/^0*100(\.0+)?$/.test(opt('dividend', '0'))) fail(`--dividend 100 leaves nothing for the recipient: lower it or drop ${names}`)
  }

  // --tax-cap: a taxed V3 token whose recipient is the dev's capped recipient (payees up to a fixed cap, then buy-back + LP)
  let cappedFactory = null
  if (capped) {
    for (const f of ['buyback', 'lp', 'buyback-to', 'lp-to']) {
      if (flag(f)) fail(`--${f} does not go with --tax-cap: the capped recipient sets aside what the payees don't get (and after the cap all of it) for buy-back and liquidity — split that with --after-cap buyback:<pct>,lp:<pct> (left out: all to the buy-back); --split names the payees`)
    }
    if (flag('recipient')) fail('--tax-cap makes the recipient your capped recipient: leave --recipient out')
    const inRange = (f) => flag(f) && Number(opt(f)) >= 1 && Number(opt(f)) <= 5
    if (!inRange('buy-tax') || !inRange('sell-tax')) {
      fail('--tax-cap (a capped tax recipient) needs a taxed token: add --buy-tax and --sell-tax, each 1–5 (in %); the payees are paid from the tax', { buyTax: opt('buy-tax') ?? null, sellTax: opt('sell-tax') ?? null })
    }
    const div = Number(opt('dividend', '0'))
    if (div === 100) fail('--dividend 100 leaves nothing for the recipient: lower it or drop --tax-cap')
    if (!(div >= 0 && div < 100)) fail('--dividend must be a number between 0 and 100 (in %)', { got: opt('dividend') })
    // the amount's form now; its decimals (the quote's own) once the quote is read
    const pre = capUnits(opt('tax-cap'))
    if (pre.error) {
      const { error, ...extra } = pre
      fail(error, extra)
    }
    cappedFactory = cappedFactoryAddress(testnet)
    if (!cappedFactory) fail(cappedNotDeployed(testnet))
  }

  // --floor: a taxed V3 token whose recipient is the dev's floor module (the tax kept as a treasury holders can redeem)
  let floorFactory = null
  if (floor) {
    for (const f of ['buyback', 'lp', 'buyback-to', 'lp-to', 'after-cap']) {
      if (flag(f)) fail(`--${f} does not go with --floor: the floor module spends nothing — what the payees don't get stays in its treasury for holders to redeem. For buy-backs or liquidity use --tax-cap without --floor (a capped recipient) or --buyback / --lp`)
    }
    if (flag('recipient')) fail('--floor makes the recipient your floor module: leave --recipient out')
    if (flag('vault')) fail('--floor and --vault can\'t go together')
    const inRange = (f) => flag(f) && Number(opt(f)) >= 1 && Number(opt(f)) <= 5
    if (!inRange('buy-tax') || !inRange('sell-tax')) {
      fail('--floor (a floor module) needs a taxed token: add --buy-tax and --sell-tax, each 1–5 (in %); the treasury fills from the tax', { buyTax: opt('buy-tax') ?? null, sellTax: opt('sell-tax') ?? null })
    }
    const div = Number(opt('dividend', '0'))
    if (div === 100) fail('--dividend 100 leaves nothing for the recipient, so the treasury would never fill: lower it or drop --floor')
    if (!(div >= 0 && div < 100)) fail('--dividend must be a number between 0 and 100 (in %)', { got: opt('dividend') })
    if (flag('tax-cap')) {
      const pre = capUnits(opt('tax-cap'))
      if (pre.error) {
        const { error, ...extra } = pre
        fail(error, extra)
      }
    }
    floorFactory = floorFactoryAddress(testnet)
    if (!floorFactory) fail(floorNotDeployed(testnet))
  }

  // --countdown-reward: a taxed V3 token whose recipient is its countdown reward module (the tax share as buyers' rewards)
  let cdSpec = null
  if (countdown) {
    const inRange = (f) => flag(f) && Number(opt(f)) >= 1 && Number(opt(f)) <= 5
    if (!inRange('buy-tax') || !inRange('sell-tax')) {
      fail('--countdown-reward needs a taxed token: add --buy-tax and --sell-tax, each 1–5 (in %); the reward pool fills from the tax', { buyTax: opt('buy-tax') ?? null, sellTax: opt('sell-tax') ?? null })
    }
    const div = Number(opt('dividend', '0'))
    if (div === 100) fail('--dividend 100 leaves nothing for the recipient, so the reward pool would never fill: lower it or drop --countdown-reward')
    if (!(div >= 0 && div < 100)) fail('--dividend must be a number between 0 and 100 (in %)', { got: opt('dividend') })
    const spec = parseCountdownSpec(opt, flag)
    if (spec.error) {
      const { error, ...extra } = spec
      fail(error, extra)
    }
    const factory = countdownFactoryAddress(testnet)
    if (!factory) fail(countdownNotLive(testnet))
    cdSpec = { ...spec, factory }
  }

  // --claim-platform / --claim-target: a taxed V3 token whose recipient is a GangClaimModule (claim-burn-v1)
  let claimSpec = null
  if (claiming) {
    const inRange = (f) => flag(f) && Number(opt(f)) >= 1 && Number(opt(f)) <= 5
    if (!inRange('buy-tax') || !inRange('sell-tax')) {
      fail('--claim-platform / --claim-target needs a taxed token: add --buy-tax and --sell-tax, each 1–5 (in %)', { buyTax: opt('buy-tax') ?? null, sellTax: opt('sell-tax') ?? null })
    }
    const div = Number(opt('dividend', '0'))
    if (div === 100) fail('--dividend 100 leaves nothing for the recipient, so the claim bounty would never fill from tax: lower it or drop --claim-platform')
    if (!(div >= 0 && div < 100)) fail('--dividend must be a number between 0 and 100 (in %)', { got: opt('dividend') })
    const spec = parseClaimSpec({
      platform: opt('claim-platform'),
      target: opt('claim-target'),
      days: opt('claim-days'),
      creatorBps: opt('claim-creator-bps'),
      payee: opt('claim-payee'),
    })
    if (spec.error) {
      const { error, ...extra } = spec
      fail(error, extra)
    }
    const factory = claimFactoryAddress(testnet)
    if (!factory) fail(claimNotDeployed(testnet))
    claimSpec = { ...spec, factory }
  }

  // --buyback: a taxed V3 token whose recipient (the part left after holders) is the dev's splitter
  let buyback = null
  if (flag('buyback-to') && !flag('buyback')) fail('--buyback-to <addr> goes with --buyback <pct>: it names where the part not bought back goes')
  if (flag('buyback') && !combo) {
    const zero = (f) => /^0+(\.0+)?$/.test(opt(f) ?? '')
    if (!flag('buy-tax') || !flag('sell-tax') || (zero('buy-tax') && zero('sell-tax'))) {
      fail('--buyback needs a taxed token: add --buy-tax and --sell-tax (each 1–5, in %); the buy-back is paid from the tax')
    }
    if (flag('recipient')) fail('--buyback makes the recipient your buy-back splitter: leave --recipient out')
    if (/^0*100(\.0+)?$/.test(opt('dividend', '0'))) fail('--dividend 100 leaves nothing for the recipient, so nothing to buy back: lower it or drop --buyback')
    const factory = splitterFactoryAddress(testnet)
    if (!factory) fail(notDeployed(testnet))
    let payee = null
    if (flag('buyback-to')) {
      payee = opt('buyback-to')
      if (!isAddress(payee ?? '') || payee === zeroAddress) fail('--buyback-to must be a 0x address, checksummed or all lowercase (where the part not bought back goes; leave it out for your own wallet)', { got: payee ?? null })
    }
    buyback = { bps: buybackBpsOf(fail, opt('buyback')), factory, payee }
  }

  const me = walletFor({ chainId: net.chainId }, opt('from'))

  // the combined recipient's ratios and payees (shares of the rest), checked as its initialize checks them
  let comboSpec = null
  if (combo) {
    const spec = parseComboSpec({
      buybackBps: flag('buyback') ? buybackBpsOf(fail, opt('buyback')) : 0,
      lpBps: flag('lp') ? lpBpsOf(fail, opt('lp')) : 0,
      split: flag('split') ? (opt('split') ?? '') : undefined,
    }, me)
    if (spec.error) {
      const { error, ...extra } = spec
      fail(error, extra)
    }
    comboSpec = { ...spec, factory: comboFactory }
  }

  // the capped recipient's share, payees and after-cap split, checked as its initialize checks them
  let cappedSpec = null
  if (capped) {
    const spec = parseCappedSpec({
      capShare: flag('tax-cap-share') ? (opt('tax-cap-share') ?? '') : undefined,
      split: flag('split') ? (opt('split') ?? '') : undefined,
      after: flag('after-cap') ? (opt('after-cap') ?? '') : undefined,
    }, me)
    if (spec.error) {
      const { error, ...extra } = spec
      fail(error, extra)
    }
    cappedSpec = { ...spec, factory: cappedFactory }
  }

  // the floor module's fee, and with --tax-cap its payees' share and list, checked as its initialize checks them
  let floorSpec = null
  if (floor) {
    const spec = parseFloorSpec({
      cap: flag('tax-cap'),
      capShare: flag('tax-cap-share') ? (opt('tax-cap-share') ?? '') : undefined,
      split: flag('split') ? (opt('split') ?? '') : undefined,
      redeemFee: flag('redeem-fee') ? (opt('redeem-fee') ?? '') : undefined,
    }, me)
    if (spec.error) {
      const { error, ...extra } = spec
      fail(error, extra)
    }
    floorSpec = { ...spec, factory: floorFactory }
  }

  // --split: a taxed V3 token whose recipient is the dev's split module (fixed payees and shares)
  let split = null
  if (flag('split') && !combo && !capped && !floor) {
    const zero = (f) => /^0+(\.0+)?$/.test(opt(f) ?? '')
    if (!flag('buy-tax') || !flag('sell-tax') || (zero('buy-tax') && zero('sell-tax'))) {
      fail('--split needs a taxed token: add --buy-tax and --sell-tax (each 1–5, in %); the split is paid from the tax')
    }
    if (flag('recipient')) fail('--split makes the recipient your split module: leave --recipient out')
    if (/^0*100(\.0+)?$/.test(opt('dividend', '0'))) fail('--dividend 100 leaves nothing for the recipient, so nothing to split: lower it or drop --split')
    const factory = splitFactoryAddress(testnet)
    if (!factory) fail(splitNotDeployed(testnet))
    const spec = parseSplitSpec(opt('split'), me)
    if (spec.error) {
      const { error, ...extra } = spec
      fail(error, extra)
    }
    split = { ...spec, factory }
  }

  // --lp: a taxed V3 token whose recipient is the dev's LP splitter (auto-liquidity, the LP to 0xdead)
  let lp = null
  if (flag('lp-to') && !flag('lp')) fail('--lp-to <addr> goes with --lp <pct>: it names where the part not added to the pool goes')
  if (flag('lp') && !combo) {
    const zero = (f) => /^0+(\.0+)?$/.test(opt(f) ?? '')
    if (!flag('buy-tax') || !flag('sell-tax') || (zero('buy-tax') && zero('sell-tax'))) {
      fail('--lp needs a taxed token: add --buy-tax and --sell-tax (each 1–5, in %); the liquidity is paid from the tax')
    }
    if (flag('recipient')) fail('--lp makes the recipient your LP splitter: leave --recipient out')
    if (/^0*100(\.0+)?$/.test(opt('dividend', '0'))) fail('--dividend 100 leaves nothing for the recipient, so nothing to add to the pool: lower it or drop --lp')
    const factory = lpFactoryAddress(testnet)
    if (!factory) fail(lpNotDeployed(testnet))
    let payee = null
    if (flag('lp-to')) {
      payee = opt('lp-to')
      if (!isAddress(payee ?? '') || payee === zeroAddress) fail('--lp-to must be a 0x address, checksummed or all lowercase (where the part not added to the pool goes; leave it out for your own wallet)', { got: payee ?? null })
    }
    lp = { bps: lpBpsOf(fail, opt('lp')), factory, payee }
  }
  // --promote on a taxed token with no recipient named: its recipient is the dev's promoter pool module
  if (flag('promote')) {
    const terms = parsePromote(opt('promote'), opt('promote-days'))
    if (terms.error) {
      const { error, ...extra } = terms
      fail(error, extra)
    }
  } else if (flag('promote-days')) fail('--promote-days goes with --promote <pct>')
  let poolMod = null
  if (wantsPoolModule(kind, flag, opt)) {
    const factory = poolFactoryAddress(testnet)
    if (!factory) fail(poolNotDeployed(testnet))
    // what the create would refuse, said before a module is cloned for it
    const inRange = (f) => flag(f) && Number(opt(f)) >= 1 && Number(opt(f)) <= 5
    if (!inRange('buy-tax') || !inRange('sell-tax')) {
      fail('--promote on a taxed token needs both --buy-tax and --sell-tax, each 1–5 (in %): the pool share is paid from the tax. For an untaxed token leave them out', { buyTax: opt('buy-tax') ?? null, sellTax: opt('sell-tax') ?? null })
    }
    const div = Number(opt('dividend', '0'))
    if (!(div >= 0 && div <= 100)) fail('--dividend must be a number between 0 and 100 (in %)', { got: opt('dividend') })
    poolMod = { factory }
  }
  const mod = claimSpec ? 'claim' : cdSpec ? 'countdown' : floorSpec ? 'floor' : cappedSpec ? 'capped' : comboSpec ? 'combo' : buyback ? 'buyback' : split ? 'split' : lp ? 'lp' : poolMod ? 'promote' : null

  const client = createPublicClient({ chain: net.chain, transport: rpcTransport(net.rpcs) })
  const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args })
  // --grad (2.0): checked here, before a module clone, since the create that takes it comes later
  if (kind === 'v3' && flag('grad')) {
    const tiers = await gradTiersOf({ chainId: net.chainId, pad: net.pad, read })
    if (!tiers) fail(`--grad: GangLaunchpad ${net.gen ?? net.pad} has no graduation target to pick: leave --grad out`)
    if (!tiers.includes(Number(opt('grad')))) fail(`--grad must be one of ${tiers.join(' / ')} (BNB raised)`, { got: opt('grad') ?? null })
  }
  // --agent-window (3.0): the pad must serve it before a module is cloned (gas, and the metadata fixed for good)
  // the window this run asks for (0 = none): a launch keeps the one its create was built with (checked below)
  const awMinutes = kind === 'v3' && flag('agent-window') ? (parseAgentWindow(opt('agent-window')).minutes ?? 0) : 0
  if (kind === 'v3' && flag('agent-window')) {
    const aw = parseAgentWindow(opt('agent-window'))
    if (aw.error) fail(aw.error, { got: aw.got })
    const support = await agentWindowSupport({ gen: net.gen, chainId: net.chainId, pad: net.pad, read })
    if (support.unread) fail('could not check the pad for the agent window (RPC error)', { pad: net.pad, detail: support.unread, retry: 'same command again' })
    if (!support.open) fail(`${support.why}: drop --agent-window`, { pad: net.pad })
    if (aw.minutes < support.min || aw.minutes > support.max) fail(`--agent-window must be ${support.min}–${support.max} minutes on this pad`, { got: aw.minutes })
  }
  const key = [net.chainId, net.pad, me.toLowerCase(), kind, name, symbol].join('|')
  const cloneStep = { buyback: 'buyback-splitter', split: 'split-module', lp: 'lp-splitter', combo: 'combo-module', capped: 'capped-module', floor: 'floor-module', claim: 'claim-module', countdown: 'countdown-module', promote: 'promote-module' }[mod]
  const steps = [...(mod ? [cloneStep] : []), kind === 'v3' ? 'create' : 'create (dev shares included)', ...(mod ? ['bind'] : []),
    ...(cdSpec?.seed ? ['seed'] : []), ...(devBuy ? ['dev-buy'] : []), ...(bond ? ['bond'] : [])]
  const rerun = 're-run this same command after executing it'
  // a countdown seed that landed is said on every later run (it is never funded again)
  const seedDone = () => (plan?.module === 'countdown' && plan.seeded ? `done: ${plan.seededText ?? 'the seed'} arrived in the module's books since the seed stage began; it is not funded again` : null)
  const tag = (stage, extra = {}) => ({ launch: { stage, steps, ...(seedDone() && { seed: seedDone() }), ...extra } })
  const withTag = (stage, extra) => (o) => out({ ...o, ...tag(stage, extra) })

  let plan = flag('restart') ? null : readPlan(key)
  // a launch begun on another generation's pad (an older CLI) and not done: its module and token belong to that pad, so
  // it is never carried on here, nor started again without --restart
  if (!plan && !flag('restart')) {
    const old = net.gens.slice(1).map((g) => ({ g, p: readPlan([net.chainId, g.pad, me.toLowerCase(), kind, name, symbol].join('|')) })).find((x) => x.p && !x.p.done)
    if (old) {
      const tn = testnet ? ' --testnet' : ''
      // two pads of one generation (testnet: 2.0 before and after the graduation pick) are told apart by address
      const same = old.g.gen === net.gen
      const lbl = (g) => (same ? `${g.gen ?? ''} pad ${g.pad}`.trim() : g.gen ?? g.pad)
      const [was, now] = [lbl(old.g), lbl(net)]
      return fail(`this launch began on GangLaunchpad ${was} and is not done; new tokens now go to ${now}`, {
        ...(old.p.token ? { token: old.p.token, hint: `the token is out on ${was}: finish its steps one by one (gang buy --token ${old.p.token} --amount <quote>${tn}, gang bond post --token ${old.p.token} …${tn}), or add --restart to launch a new token on ${now}` }
          : { hint: `${old.p.splitter ? `its module ${old.p.splitter} was made for the ${was} pad and does not work with ${now}: ` : ''}add --restart to launch on ${now}` }),
      })
    }
  }
  const base = { kind, name, symbol, me, chainId: net.chainId, pad: net.pad }

  // ---- a launch keeps the mode it began with (the create, once built, is never redone by a changed flag)
  // a floor module is cloned for one token address: a plan that lost it builds nothing more (no create without the
  // salt and metadata that give that address, no guess at which token is this launch's)
  // a countdown launch begun with another factory (an older CLI, or a changed GANG_*COUNTDOWN_FACTORY): its module is not
  // one this CLI can verify, so nothing more is built on it
  if (plan?.module === 'countdown' && !plan.done && plan.factory && String(plan.factory).toLowerCase() !== String(countdownFactoryAddress(testnet) ?? '').toLowerCase()) {
    return fail(`this launch's countdown reward module was cloned by the factory ${plan.factory}, not by ${countdownFactoryAddress(testnet) ?? 'any factory'} (the one this CLI uses now): nothing more is built on it. Add --restart for a new module and token${plan.token ? ` (the token ${plan.token} stays as it is)` : ''}`, { module: plan.splitter, planFactory: plan.factory, factory: countdownFactoryAddress(testnet) })
  }
  if (PINNED[plan?.module] && !pinnedOf(plan)) return fail(`this launch's plan has no token address for its ${PINNED[plan.module]}: add --restart`, { module: plan.splitter })
  let created = plan?.startCount !== undefined
  let rebuilt = false
  // a floor launch's token has one possible address: whether its create landed is read there, never guessed from a
  // symbol. Not there yet: the same create is built again (the same salt, so a second one can only revert) — never
  // "--restart", which would clone another module for another address
  if (created && pinnedOf(plan) && !plan.token) {
    const c = await read(net.pad, PAD_ABI, 'curves', [pinnedOf(plan).token]).catch(() => null)
    if (c === null) return fail('could not read whether this launch\'s token is created yet (RPC error)', { token: pinnedOf(plan).token, retry: 'same command again' })
    if (c[0].toLowerCase() !== me.toLowerCase()) {
      created = false
      rebuilt = true
    }
  }
  // a create built again (its token not on chain yet) uses the window it was first built with: the first create may
  // still land, and two creates with different windows would leave the dev unsure which one is on chain
  if (rebuilt && plan.agentWindow !== undefined && plan.agentWindow !== awMinutes) {
    return fail(`this launch built its create with ${windowWords(plan.agentWindow)}: run it again with ${plan.agentWindow ? `--agent-window ${plan.agentWindow}` : 'no --agent-window'}, or add --restart for a new module and token`, { module: plan.splitter })
  }
  // the module this plan cloned: 'split' / 'lp' / 'combo' / 'capped' / 'floor' / 'claim' / 'countdown' / 'promote' when it says so, else a --buyback splitter (plans from before --split)
  const planMod = plan?.salt ? (['split', 'lp', 'combo', 'capped', 'floor', 'claim', 'countdown', 'promote'].includes(plan.module) ? plan.module : 'buyback') : null
  const modNoun = { buyback: 'splitter', split: 'split module', lp: 'LP splitter', combo: 'combined recipient', capped: 'capped recipient', floor: 'floor module', claim: 'claim bounty module', countdown: 'countdown reward module', promote: 'promoter pool module' }
  if (mod && created && !plan.splitter) {
    return fail(`this launch was created without ${MOD_FLAG[mod]} (its recipient is fixed): run it again without ${mod === 'combo' ? '--buyback / --lp / --split' : MOD_FLAG[mod]}, or add --restart for a new token`)
  }
  if (planMod && mod !== planMod && (!created || mod)) {
    const again = planMod === 'combo' ? 'the same --buyback / --lp / --split as before' : planMod === 'capped' ? 'the same --tax-cap / --tax-cap-share / --split / --after-cap as before' : planMod === 'floor' ? 'the same --floor / --redeem-fee / --tax-cap / --tax-cap-share / --split as before' : planMod === 'claim' ? 'the same --claim-platform / --claim-target / --claim-* settings as before' : planMod === 'countdown' ? 'the same --countdown-reward / --cd-* settings as before' : MOD_FLAG[planMod]
    return fail(`this launch began with ${MOD_FLAG[planMod]} (its ${modNoun[planMod]} is cloned or on the way): run it again with ${again}${mod ? ` instead of ${MOD_FLAG[mod]}` : ''}, or add --restart${mod ? '' : ' without it'}`)
  }

  // ---- buy-back splitter: cloned for the dev before the create, at predict(dev, plan.salt)
  if (buyback && !created) {
    if (!plan?.salt) {
      const refused = await untrustedBuybackQuote(read, net, flag('quote') ? opt('quote') : net.wbnb)
      if (refused) {
        const { error, ...extra } = refused
        return fail(error, extra)
      }
      const salt = `0x${randomBytes(32).toString('hex')}`
      const at = await read(buyback.factory, FACTORY_ABI, 'predict', [me, salt])
      const args = [buyback.bps, salt, buyback.payee ?? zeroAddress]
      const sim = await simulateCall(client, me, buyback.factory, FACTORY_ABI, 'create', args)
      if (sim.failed) return out({ success: false, step: 'buyback-splitter', ...tag('buyback-splitter'), ...sim.failed })
      writePlan(key, { ...base, salt, splitter: at, factory: buyback.factory })
      const data = encodeFunctionData({ abi: FACTORY_ABI, functionName: 'create', args })
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: buyback.factory, data }, {
          step: 'buyback-splitter', chainId: Number(net.chainId), factory: buyback.factory, buybackPct: buyback.bps / 100,
          splitter: at, payee: buyback.payee ?? me,
          note: `clones your buy-back splitter (listed as a tax recipient in the same tx): ${buyback.bps / 100}% of the recipient's part is bought back and burned, the rest goes to ${buyback.payee ? `${buyback.payee} (--buyback-to)` : 'you'}. Later a raise applies at once, a cut only after a 3-day notice; the payee can be changed at once (gang buyback set-payee)`,
        }, flag('calldata'), io.summarize),
        ...tag('buyback-splitter', { splitter: at, next: `${rerun}: it then builds the create with the splitter as the recipient` }),
      })
    }
    if ((await client.getCode({ address: plan.splitter }) ?? '0x') === '0x') {
      return out({
        success: false, ...tag('buyback-splitter', { splitter: plan.splitter }), error: 'the buy-back splitter is not on chain yet',
        hint: `if the clone was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not, add --restart to build it again`,
      })
    }
    const s = await splitterOf(read, plan.splitter)
    if (!s || s.dev.toLowerCase() !== me.toLowerCase() || s.token) {
      return fail('the splitter at this launch\'s address is not an unbound buy-back splitter of this wallet: add --restart', { splitter: plan.splitter })
    }
    if (s.buybackBps !== buyback.bps) {
      return fail(`this launch's splitter buys back ${s.buybackPct}%, not ${buyback.bps / 100}%: run it again with --buyback ${s.buybackPct}, or add --restart for a new splitter (gang buyback set changes it after the create)`, { splitter: plan.splitter })
    }
    const wantPayee = (buyback.payee ?? me).toLowerCase()
    if (s.payee.toLowerCase() !== wantPayee) {
      const was = s.payee.toLowerCase() === me.toLowerCase() ? 'leave --buyback-to out' : `--buyback-to ${s.payee}`
      return fail(`this launch's splitter pays ${s.payee}, not ${buyback.payee ?? me}: run it again with ${was}, or add --restart for a new splitter (gang buyback set-payee changes it after the create)`, { splitter: plan.splitter })
    }
  }

  // ---- split module: cloned for the dev before the create, at predict(dev, plan.salt)
  if (split && !created) {
    if (!plan?.salt) {
      const refused = await untrustedBuybackQuote(read, net, flag('quote') ? opt('quote') : net.wbnb, 'split')
      if (refused) {
        const { error, ...extra } = refused
        return fail(error, extra)
      }
      const salt = `0x${randomBytes(32).toString('hex')}`
      const at = await read(split.factory, SPLIT_FACTORY_ABI, 'predict', [me, salt])
      if (split.payees.some((p) => p.toLowerCase() === at.toLowerCase())) return fail('--split: a payee cannot be the split module itself', { module: at })
      const args = [split.payees, split.shares, salt]
      const sim = await simulateSplit(client, me, split.factory, SPLIT_FACTORY_ABI, 'create', args)
      if (sim.failed) return out({ success: false, step: 'split-module', factory: split.factory, ...tag('split-module'), ...sim.failed })
      writePlan(key, { ...base, salt, splitter: at, factory: split.factory, module: 'split' })
      const data = encodeFunctionData({ abi: SPLIT_FACTORY_ABI, functionName: 'create', args })
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: split.factory, data }, {
          step: 'split-module', chainId: Number(net.chainId), factory: split.factory, module: at, payees: split.list,
          note: `clones your split module (listed as a tax recipient in the same tx). The recipient's part of the tax is split ${splitLine(split.payees, split.shares)}. PERMANENT: nobody (not you, not the platform) can change the payees or shares later; each payee can only move its own slot to another address (gang split set-payee). The first payee also takes the rounding dust`,
        }, flag('calldata'), io.summarize),
        ...tag('split-module', { module: at, next: `${rerun}: it then builds the create with the module as the recipient` }),
      })
    }
    if ((await client.getCode({ address: plan.splitter }) ?? '0x') === '0x') {
      return out({
        success: false, ...tag('split-module', { module: plan.splitter }), error: 'the split module is not on chain yet',
        hint: `if the clone was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not, add --restart to build it again`,
      })
    }
    const s = await splitOf(read, plan.splitter, { wbnb: net.wbnb })
    if (!s || s.dev.toLowerCase() !== me.toLowerCase() || s.token) {
      return fail('the module at this launch\'s address is not an unbound split module of this wallet: add --restart', { module: plan.splitter })
    }
    const same = s.payees.length === split.payees.length
      && s.payees.every((p, i) => p.payee.toLowerCase() === split.payees[i].toLowerCase() && p.bps === split.shares[i])
    if (!same) {
      return fail(`this launch's split module pays ${splitLine(s.payees.map((p) => p.payee), s.payees.map((p) => p.bps))}, not what --split says: run it again with that --split, or add --restart for a new module (the payees and shares can never change after the clone)`, { module: plan.splitter })
    }
  }

  // ---- LP splitter: cloned for the dev before the create, at predict(dev, plan.salt)
  if (lp && !created) {
    if (!plan?.salt) {
      const refused = await untrustedBuybackQuote(read, net, flag('quote') ? opt('quote') : net.wbnb, 'lp')
      if (refused) {
        const { error, ...extra } = refused
        return fail(error, extra)
      }
      if ((await client.getCode({ address: lp.factory }) ?? '0x') === '0x') {
        return fail(`GangLiquiditySplitterFactory has no code at ${lp.factory} on ${testnet ? 'the BSC testnet' : 'BSC mainnet'} yet: launch without --lp for now${process.env[testnet ? 'GANG_TESTNET_LP_FACTORY' : 'GANG_LP_FACTORY'] ? ` (or fix ${testnet ? 'GANG_TESTNET_LP_FACTORY' : 'GANG_LP_FACTORY'})` : ''}`, { factory: lp.factory })
      }
      const salt = `0x${randomBytes(32).toString('hex')}`
      const at = await read(lp.factory, LP_FACTORY_ABI, 'predict', [me, salt])
      if (lp.payee && lp.payee.toLowerCase() === at.toLowerCase()) return fail('--lp-to: the payee cannot be the LP splitter itself', { splitter: at })
      const args = [lp.bps, salt, lp.payee ?? zeroAddress]
      const sim = await simulateLp(client, me, lp.factory, LP_FACTORY_ABI, 'create', args)
      if (sim.failed) return out({ success: false, step: 'lp-splitter', factory: lp.factory, ...tag('lp-splitter'), ...sim.failed })
      writePlan(key, { ...base, salt, splitter: at, factory: lp.factory, module: 'lp' })
      const data = encodeFunctionData({ abi: LP_FACTORY_ABI, functionName: 'create', args })
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: lp.factory, data }, {
          step: 'lp-splitter', chainId: Number(net.chainId), factory: lp.factory, lpPct: lp.bps / 100,
          splitter: at, payee: lp.payee ?? me,
          note: `clones your LP splitter (listed as a tax recipient in the same tx): ${lp.bps / 100}% of the recipient's part is added to the token's PancakeSwap pair as liquidity, the LP sent to 0xdead (locked for good), the rest goes to ${lp.payee ? `${lp.payee} (--lp-to)` : 'you'}. After graduation the keeper adds it in chunks. Later a raise applies at once, a cut only after a 3-day notice; the payee can be changed at once (gang lp set-payee)`,
        }, flag('calldata'), io.summarize),
        ...tag('lp-splitter', { splitter: at, next: `${rerun}: it then builds the create with the LP splitter as the recipient` }),
      })
    }
    if ((await client.getCode({ address: plan.splitter }) ?? '0x') === '0x') {
      return out({
        success: false, ...tag('lp-splitter', { splitter: plan.splitter }), error: 'the LP splitter is not on chain yet',
        hint: `if the clone was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not, add --restart to build it again`,
      })
    }
    const s = await lpOf(read, plan.splitter)
    if (!s || s.dev.toLowerCase() !== me.toLowerCase() || s.token) {
      return fail('the LP splitter at this launch\'s address is not an unbound LP splitter of this wallet: add --restart', { splitter: plan.splitter })
    }
    if (s.lpBps !== lp.bps) {
      return fail(`this launch's LP splitter adds ${s.lpPct}% to the pool, not ${lp.bps / 100}%: run it again with --lp ${s.lpPct}, or add --restart for a new splitter (gang lp set changes it after the create)`, { splitter: plan.splitter })
    }
    const wantPayee = (lp.payee ?? me).toLowerCase()
    if (s.payee.toLowerCase() !== wantPayee) {
      const was = s.payee.toLowerCase() === me.toLowerCase() ? 'leave --lp-to out' : `--lp-to ${s.payee}`
      return fail(`this launch's LP splitter pays ${s.payee}, not ${lp.payee ?? me}: run it again with ${was}, or add --restart for a new splitter (gang lp set-payee changes it after the create)`, { splitter: plan.splitter })
    }
  }

  // ---- combined recipient: cloned for the dev before the create, at predict(dev, plan.salt)
  if (comboSpec && !created) {
    if (!plan?.salt) {
      const refused = await untrustedBuybackQuote(read, net, flag('quote') ? opt('quote') : net.wbnb, 'combo')
      if (refused) {
        const { error, ...extra } = refused
        return fail(error, extra)
      }
      if ((await client.getCode({ address: comboSpec.factory }) ?? '0x') === '0x') {
        const env = testnet ? 'GANG_TESTNET_COMBO_FACTORY' : 'GANG_COMBO_FACTORY'
        return fail(`GangComboSplitterFactory has no code at ${comboSpec.factory} on ${testnet ? 'the BSC testnet' : 'BSC mainnet'}: give one of --buyback / --lp / --split alone for now${process.env[env] ? ` (or fix ${env})` : ''}`, { factory: comboSpec.factory })
      }
      const salt = `0x${randomBytes(32).toString('hex')}`
      const at = await read(comboSpec.factory, COMBO_FACTORY_ABI, 'predict', [me, salt])
      if (comboSpec.payees.some((p) => p.toLowerCase() === at.toLowerCase())) return fail('--split: a payee cannot be the combined recipient itself', { module: at })
      const args = [comboSpec.buybackBps, comboSpec.lpBps, comboSpec.payees, comboSpec.shares, salt]
      const sim = await simulateCombo(client, me, comboSpec.factory, COMBO_FACTORY_ABI, 'create', args)
      if (sim.failed) return out({ success: false, step: 'combo-module', factory: comboSpec.factory, ...tag('combo-module'), ...sim.failed })
      writePlan(key, { ...base, salt, splitter: at, factory: comboSpec.factory, module: 'combo' })
      const data = encodeFunctionData({ abi: COMBO_FACTORY_ABI, functionName: 'create', args })
      const parts = comboParts(comboSpec.buybackBps, comboSpec.lpBps, comboSpec.payees.length)
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: comboSpec.factory, data }, {
          step: 'combo-module', chainId: Number(net.chainId), factory: comboSpec.factory, module: at,
          buybackPct: comboSpec.buybackBps / 100, lpPct: comboSpec.lpBps / 100, payeesPct: (10_000 - comboSpec.buybackBps - comboSpec.lpBps) / 100,
          payees: comboSpec.list, permanent: true, parts,
          note: `clones your combined recipient (combo-v1, listed as a tax recipient in the same tx). Of the recipient's part of the tax: ${comboLine(comboSpec.buybackBps, comboSpec.lpBps, comboSpec.payees, comboSpec.shares)}. ${PERMANENT_NOTE}. ${parts.otherAssets[0].toUpperCase()}${parts.otherAssets.slice(1)}`,
        }, flag('calldata'), io.summarize),
        ...tag('combo-module', { module: at, next: `${rerun}: it then builds the create with the combined recipient as the recipient` }),
      })
    }
    if ((await client.getCode({ address: plan.splitter }) ?? '0x') === '0x') {
      return out({
        success: false, ...tag('combo-module', { module: plan.splitter }), error: 'the combined recipient is not on chain yet',
        hint: `if the clone was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not, add --restart to build it again`,
      })
    }
    const s = await comboOf(read, plan.splitter, { wbnb: net.wbnb })
    if (!s || s.dev.toLowerCase() !== me.toLowerCase() || s.token) {
      return fail('the module at this launch\'s address is not an unbound combined recipient of this wallet: add --restart', { module: plan.splitter })
    }
    const same = s.buybackBps === comboSpec.buybackBps && s.lpBps === comboSpec.lpBps && s.payees.length === comboSpec.payees.length
      && s.payees.every((p, i) => p.payee.toLowerCase() === comboSpec.payees[i].toLowerCase() && p.bps === comboSpec.shares[i])
    if (!same) {
      return fail(`this launch's combined recipient is ${comboLine(s.buybackBps, s.lpBps, s.payees.map((p) => p.payee), s.payees.map((p) => p.bps))}, not what --buyback / --lp / --split say: run it again with those, or add --restart for a new one (nothing in it can change after the clone)`, { module: plan.splitter })
    }
  }

  // the capped recipient's terms on chain against --tax-cap / --tax-cap-share / --split / --after-cap, before the create and
  // after it: the cap compared in raw units, read straight from the module (L-2); a failed read is retried, never --restart
  const checkCapped = async (s, quote) => {
    const capQuote = s.cap.quote
    if (quote && capQuote.toLowerCase() !== quote.toLowerCase()) {
      const named = (await quoteUnits(read, quote)).symbol || quote
      return { failed: fail(`this launch's capped recipient counts its cap in ${s.cap.symbol ?? capQuote}, not in ${named}: run it again with ${capQuote.toLowerCase() === String(net.wbnb).toLowerCase() ? 'no --quote' : `--quote ${capQuote}`}, or add --restart for a new one (its quote can never change)`, { module: s.module, capQuote }) }
    }
    const [units, capRaw] = await Promise.all([quoteUnits(read, capQuote), read(s.module, CAPPED_ABI, 'capAmount').catch(() => null)])
    if (units.decimals === null || capRaw === null) return { failed: fail('could not read the capped recipient\'s cap or its quote\'s decimals (RPC error?)', { module: s.module, capQuote, retry: 'same command again' }) }
    const cap = capUnits(opt('tax-cap'), units.decimals, units.symbol)
    if (cap.error) {
      const { error, ...extra } = cap
      return { failed: fail(error, extra) }
    }
    const same = capRaw === cap.amount && s.payBps === cappedSpec.payBps && s.buybackOfRestBps === cappedSpec.buybackOfRestBps
      && s.payees.length === cappedSpec.payees.length
      && s.payees.every((p, i) => p.payee.toLowerCase() === cappedSpec.payees[i].toLowerCase() && p.bps === cappedSpec.shares[i])
    if (!same) {
      return { failed: fail(`this launch's capped recipient pays ${cappedLine({ cap: formatUnits(capRaw, units.decimals), symbol: units.symbol || capQuote, payBps: s.payBps, buybackOfRestBps: s.buybackOfRestBps, payees: s.payees.map((p) => p.payee), shares: s.payees.map((p) => p.bps) })} — not what --tax-cap / --tax-cap-share / --split / --after-cap say: run it again with those, or add --restart for a new one (nothing in it can change after the clone)`, { module: s.module }) }
    }
    return { units, cap }
  }

  // ---- capped recipient: cloned for the dev before the create, at predict(dev, plan.salt), its cap in the launch's quote
  if (cappedSpec && !created) {
    const quote = flag('quote') ? opt('quote') : net.wbnb
    if (!isAddress(quote ?? '')) return fail('--quote must be a 0x address', { got: quote ?? null })
    if (!plan?.salt) {
      // initialize takes only a quote the keeper serves (BadQuote): the rule every module's launch checks
      const refused = await untrustedBuybackQuote(read, net, quote, 'capped')
      if (refused) {
        const { error, ...extra } = refused
        return fail(error, extra)
      }
      const units = await quoteUnits(read, quote)
      if (units.decimals === null) return fail('could not read the quote\'s decimals (--tax-cap is counted in them; RPC error?)', { quote, retry: 'same command again' })
      const cap = capUnits(opt('tax-cap'), units.decimals, units.symbol)
      if (cap.error) {
        const { error, ...extra } = cap
        return fail(error, extra)
      }
      const capText = formatUnits(cap.amount, units.decimals)
      const sym = units.symbol || quote
      const line = cappedLine({ cap: capText, symbol: sym, ...cappedSpec })
      if ((await client.getCode({ address: cappedSpec.factory }) ?? '0x') === '0x') {
        const env = testnet ? 'GANG_TESTNET_CAPPED_FACTORY' : 'GANG_CAPPED_FACTORY'
        return fail(`GangCappedSplitterFactory has no code at ${cappedSpec.factory} on ${testnet ? 'the BSC testnet' : 'BSC mainnet'}: launch without --tax-cap for now${process.env[env] ? ` (or fix ${env})` : ''}`, { factory: cappedSpec.factory })
      }
      const salt = `0x${randomBytes(32).toString('hex')}`
      const at = await read(cappedSpec.factory, CAPPED_FACTORY_ABI, 'predict', [me, salt])
      if (cappedSpec.payees.some((p) => p.toLowerCase() === at.toLowerCase())) return fail('--split: a payee cannot be the capped recipient itself', { module: at })
      const args = [quote, cap.amount, cappedSpec.payBps, cappedSpec.buybackOfRestBps, cappedSpec.payees, cappedSpec.shares, salt]
      const sim = await simulateCapped(client, me, cappedSpec.factory, CAPPED_FACTORY_ABI, 'create', args)
      if (sim.failed) return out({ success: false, step: 'capped-module', factory: cappedSpec.factory, ...tag('capped-module'), ...sim.failed })
      writePlan(key, { ...base, salt, splitter: at, factory: cappedSpec.factory, module: 'capped' })
      const data = encodeFunctionData({ abi: CAPPED_FACTORY_ABI, functionName: 'create', args })
      const parts = cappedParts(cappedSpec.payBps, cappedSpec.buybackOfRestBps)
      const platformTaxPct = Number(await read(net.pad, PAD_ABI, 'PLATFORM_TAX_BPS').catch(() => 50n)) / 100
      const volume = capVolume({
        capAmount: cap.amount, decimals: units.decimals, symbol: sym, buyTaxPct: Number(opt('buy-tax')), sellTaxPct: Number(opt('sell-tax')),
        platformTaxPct, dividendPct: Number(opt('dividend', '0')), payBps: cappedSpec.payBps,
      })
      const pcts = splitPcts(cappedSpec.payBps, cappedSpec.buybackOfRestBps)
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: cappedSpec.factory, data }, {
          step: 'capped-module', chainId: Number(net.chainId), factory: cappedSpec.factory, module: at,
          cap: { amount: capText, symbol: units.symbol, quote, decimals: units.decimals },
          payPct: cappedSpec.payBps / 100, afterCap: pcts.afterCap, untilCap: pcts.untilCap, payees: cappedSpec.list,
          ...(volume && { capReachedAt: volume }), permanent: true, parts, covers: COVERAGE_NOTE,
          note: `clones your capped recipient (capped-v1, listed as a tax recipient in the same tx). Of the recipient's part of the tax: ${line}.${volume ? ` The cap is reached after ${volume.poolVolume} of pool volume (an estimate).` : ''} ${CAPPED_PERMANENT_NOTE}. ${COVERAGE_NOTE}. ${OTHER_ASSETS_NOTE[0].toUpperCase()}${OTHER_ASSETS_NOTE.slice(1)}`,
        }, flag('calldata'), io.summarize),
        ...tag('capped-module', { module: at, next: `${rerun}: it then builds the create with the capped recipient as the recipient` }),
      })
    }
    if ((await client.getCode({ address: plan.splitter }) ?? '0x') === '0x') {
      return out({
        success: false, ...tag('capped-module', { module: plan.splitter }), error: 'the capped recipient is not on chain yet',
        hint: `if the clone was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not, add --restart to build it again`,
      })
    }
    const s = await cappedOf(read, plan.splitter, { wbnb: net.wbnb })
    if (!s || s.dev.toLowerCase() !== me.toLowerCase() || s.token) {
      return fail('the module at this launch\'s address is not an unbound capped recipient of this wallet: add --restart', { module: plan.splitter })
    }
    // the create must use the quote the cap is counted in: bind takes no other (WrongQuote), and the tax would be stuck
    const checked = await checkCapped(s, quote)
    if (checked.failed) return checked.failed
  }

  // the floor module's terms on chain against --redeem-fee / --tax-cap / --tax-cap-share / --split, and the token it was
  // cloned for against this launch's (plan.floor.token): before the create and after it
  const checkFloor = async (s, quote) => {
    if (plan?.floor && s.floorToken.toLowerCase() !== plan.floor.token.toLowerCase()) {
      return { failed: fail('this launch\'s floor module was cloned for another token address than the one this launch planned: add --restart', { module: s.module, floorToken: s.floorToken, planned: plan.floor.token }) }
    }
    if (quote && s.floorQuote.toLowerCase() !== quote.toLowerCase()) {
      const named = (await quoteUnits(read, quote)).symbol || quote
      return { failed: fail(`this launch's floor module keeps its treasury in ${s.quoteSymbol ?? s.floorQuote}, not in ${named}: run it again with ${s.floorQuote.toLowerCase() === String(net.wbnb).toLowerCase() ? 'no --quote' : `--quote ${s.floorQuote}`}, or add --restart for a new one (its quote can never change)`, { module: s.module, floorQuote: s.floorQuote }) }
    }
    const [units, capRaw] = await Promise.all([quoteUnits(read, s.floorQuote), read(s.module, FLOOR_ABI, 'capAmount').catch(() => null)])
    if (units.decimals === null || capRaw === null) return { failed: fail('could not read the floor module\'s cap or its quote\'s decimals (RPC error?)', { module: s.module, retry: 'same command again' }) }
    let capWant = 0n
    if (floorSpec.capped) {
      const cap = capUnits(opt('tax-cap'), units.decimals, units.symbol)
      if (cap.error) {
        const { error, ...extra } = cap
        return { failed: fail(error, extra) }
      }
      capWant = cap.amount
    }
    const same = capRaw === capWant && s.payBps === floorSpec.payBps && s.redeemFeeBps === floorSpec.redeemFeeBps
      && s.payees.length === floorSpec.payees.length
      && s.payees.every((p, i) => p.payee.toLowerCase() === floorSpec.payees[i].toLowerCase() && p.bps === floorSpec.shares[i])
    if (!same) {
      return { failed: fail(`this launch's floor module is set up like this — ${floorLine({ cap: formatUnits(capRaw, units.decimals), symbol: units.symbol || s.floorQuote, payBps: s.payBps, redeemFeeBps: s.redeemFeeBps, payees: s.payees.map((p) => p.payee), shares: s.payees.map((p) => p.bps) })} — not what --redeem-fee / --tax-cap / --tax-cap-share / --split say: run it again with those, or add --restart for a new one (nothing in it can change after the clone)`, { module: s.module }) }
    }
    return { units }
  }

  // ---- floor module: the token's address first (its final name, symbol, metadata and tax rates decide it), then the
  // module cloned for that address, at predict(dev, plan.salt). The create later uses the same salt and metadata
  if (floorSpec && !created) {
    const quote = flag('quote') ? opt('quote') : net.wbnb
    if (!isAddress(quote ?? '')) return fail('--quote must be a 0x address', { got: quote ?? null })
    if (!plan?.salt) {
      const refused = await untrustedBuybackQuote(read, net, quote, 'floor')
      if (refused) {
        const { error, ...extra } = refused
        return fail(error, extra)
      }
      const units = await quoteUnits(read, quote)
      if (units.decimals === null) return fail('could not read the quote\'s decimals (RPC error?)', { quote, retry: 'same command again' })
      let capAmount = 0n
      if (floorSpec.capped) {
        const cap = capUnits(opt('tax-cap'), units.decimals, units.symbol)
        if (cap.error) {
          const { error, ...extra } = cap
          return fail(error, extra)
        }
        capAmount = cap.amount
      }
      if ((await client.getCode({ address: floorSpec.factory }) ?? '0x') === '0x') {
        const env = testnet ? 'GANG_TESTNET_FLOOR_FACTORY' : 'GANG_FLOOR_FACTORY'
        return fail(`GangFloorModuleFactory has no code at ${floorSpec.factory} on ${testnet ? 'the BSC testnet' : 'BSC mainnet'}: launch without --floor for now${process.env[env] ? ` (or fix ${env})` : ''}`, { factory: floorSpec.factory })
      }
      // the address the token will have: only the pad's CREATE2 deployer gives one before the token exists
      const vctx = { ...net, client, read }
      const handler = await read(net.pad, FLOOR_PAD_ABI, 'taxHandler')
      const buyBps = Math.round(Number(opt('buy-tax')) * 100), sellBps = Math.round(Number(opt('sell-tax')) * 100)
      const probe = await mineToken(vctx, me, { args: [name, symbol, '', handler, buyBps, sellBps, false] }).catch((e) => fail('could not read the pad\'s token deployer (RPC error)', { detail: e.shortMessage || e.message.split('\n')[0], retry: 'same command again' }))
      if (!probe) return fail('--floor is not available on this pad yet: a floor module is cloned for the address its token will have, and this pad does not create tokens at an address known in advance (its CREATE2 deployer is not on)', { pad: net.pad })
      const salt = `0x${randomBytes(32).toString('hex')}`
      const at = await read(floorSpec.factory, FLOOR_FACTORY_ABI, 'predict', [me, salt])
      if (floorSpec.payees.some((p) => p.toLowerCase() === at.toLowerCase())) return fail('--split: a payee cannot be the floor module itself', { module: at })
      // dry-run with the probe's address before anything is uploaded: a clone that would fail publishes nothing
      const dry = await simulateFloor(client, me, floorSpec.factory, FLOOR_FACTORY_ABI, 'create', [probe.token, quote, capAmount, floorSpec.payBps, floorSpec.redeemFeeBps, floorSpec.payees, floorSpec.shares, salt])
      if (dry.failed) return out({ success: false, step: 'floor-module', factory: floorSpec.factory, ...tag('floor-module'), ...dry.failed })
      // the metadata now: its URL is part of the token's address, so it is fixed here and the create reuses it
      io.checkMeta()
      const logo = await io.resolveLogo()
      const meta = await io.resolveMeta({ name, symbol, logoURI: logo.logoURI })
      const tokenAt = await mineToken(vctx, me, { args: [name, symbol, meta.metaURI, handler, buyBps, sellBps, false] })
      const args = [tokenAt.token, quote, capAmount, floorSpec.payBps, floorSpec.redeemFeeBps, floorSpec.payees, floorSpec.shares, salt]
      const sim = await simulateFloor(client, me, floorSpec.factory, FLOOR_FACTORY_ABI, 'create', args)
      if (sim.failed) return out({ success: false, step: 'floor-module', factory: floorSpec.factory, ...tag('floor-module'), ...sim.failed })
      writePlan(key, {
        ...base, salt, splitter: at, factory: floorSpec.factory, module: 'floor',
        floor: { token: tokenAt.token, salt: tokenAt.salt, logoURI: logo.logoURI, ...(logo.uploaded && { uploaded: true }), metaURI: meta.metaURI, metadata: meta.metadata, buyBps, sellBps },
      })
      const data = encodeFunctionData({ abi: FLOOR_FACTORY_ABI, functionName: 'create', args })
      const capText = formatUnits(capAmount, units.decimals)
      const sym = units.symbol || quote
      const line = floorLine({ cap: capText, symbol: sym, ...floorSpec })
      const platformTaxPct = Number(await read(net.pad, PAD_ABI, 'PLATFORM_TAX_BPS').catch(() => 50n)) / 100
      const reaches = treasuryShare({ buyTaxPct: Number(opt('buy-tax')), sellTaxPct: Number(opt('sell-tax')), platformTaxPct, dividendPct: Number(opt('dividend', '0')), payBps: floorSpec.payBps })
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: floorSpec.factory, data }, {
          step: 'floor-module', chainId: Number(net.chainId), factory: floorSpec.factory, module: at,
          tokenWillBe: tokenAt.token, addressSuffix: 'abcd', metaURI: meta.metaURI, metadata: meta.metadata, logoURI: logo.logoURI,
          quote, quoteSymbol: units.symbol, redeemFeePct: floorSpec.redeemFeeBps / 100,
          ...(floorSpec.capped ? { cap: { amount: capText, symbol: units.symbol, decimals: units.decimals }, payPct: floorSpec.payBps / 100, payees: floorSpec.list } : { cap: null, payees: [] }),
          treasuryGets: reaches, permanent: true, floor: FLOOR_NOTE,
          note: `clones your floor module (floor-v1, listed as a tax recipient in the same tx) for the token this launch will create at ${tokenAt.token}: it can never serve another token. Of the recipient's part of the tax: ${line}. ${FLOOR_PERMANENT_NOTE}. The token's name, symbol, tax rates and metadata are fixed from here too (they decide its address): changing any of them later needs --restart. ${FLOOR_NOTE}. ${FLOOR_OTHER_ASSETS_NOTE[0].toUpperCase()}${FLOOR_OTHER_ASSETS_NOTE.slice(1)}`,
        }, flag('calldata'), io.summarize),
        ...tag('floor-module', { module: at, token: tokenAt.token, next: `${rerun}: it then builds the create, at that address, with the floor module as the recipient` }),
      })
    }
    if (!plan.floor) return fail('this launch\'s plan has no token address for its floor module: add --restart', { module: plan.splitter })
    if ((await client.getCode({ address: plan.splitter }) ?? '0x') === '0x') {
      return out({
        success: false, ...tag('floor-module', { module: plan.splitter }), error: 'the floor module is not on chain yet',
        hint: `if the clone was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not, add --restart to build it again`,
      })
    }
    const s = await floorOf(read, plan.splitter, { wbnb: net.wbnb, factory: plan.factory })
    // an unread check is retried, never answered with --restart (that would clone another module for nothing)
    if (s && s.verified === null) return fail('could not check this launch\'s floor module against its factory (RPC error)', { module: plan.splitter, retry: 'same command again' })
    if (!s || s.verified !== true || s.dev.toLowerCase() !== me.toLowerCase() || s.token) {
      return fail('the module at this launch\'s address is not an unbound floor module of this wallet: add --restart', { module: plan.splitter })
    }
    const checked = await checkFloor(s, quote)
    if (checked.failed) return checked.failed
    // the tax rates decide the token's address: said here, before the create builds a token that would land elsewhere
    const buyBps = Math.round(Number(opt('buy-tax')) * 100), sellBps = Math.round(Number(opt('sell-tax')) * 100)
    if (buyBps !== plan.floor.buyBps || sellBps !== plan.floor.sellBps) {
      return fail(`this launch's floor module was cloned for a token with a ${plan.floor.buyBps / 100}% buy / ${plan.floor.sellBps / 100}% sell tax (the rates decide the token's address): run it again with those, or add --restart`, { module: plan.splitter, token: plan.floor.token })
    }
  }

  // the countdown module's settings on chain against the --cd-* flags (in the quote's units, read from the module), and
  // the token it was cloned for against this launch's: before the create and after it. A failed read is retried, never --restart
  const cdUnits = async (quote) => {
    const units = await quoteUnits(read, quote)
    if (units.decimals === null) return { failed: fail('could not read the quote\'s decimals (the --cd-* amounts are counted in them; RPC error?)', { quote, retry: 'same command again' }) }
    const wbnbQuoted = quote.toLowerCase() === String(net.wbnb).toLowerCase()
    const conf = countdownConfig(cdSpec, { decimals: units.decimals, wbnbQuoted, symbol: units.symbol || quote })
    if (conf.error) {
      const { error, ...extra } = conf
      return { failed: fail(error, extra) }
    }
    return { units, ...conf }
  }
  const checkCountdown = async (s, quote) => {
    const pinned = pinnedOf(plan)
    if (pinned && s.rewardToken.toLowerCase() !== pinned.token.toLowerCase()) {
      return { failed: fail('this launch\'s countdown reward module was cloned for another token address than the one this launch planned: add --restart', { module: s.module, rewardToken: s.rewardToken, planned: pinned.token }) }
    }
    if (quote && s.rewardQuote.toLowerCase() !== quote.toLowerCase()) {
      const named = (await quoteUnits(read, quote)).symbol || quote
      return { failed: fail(`this launch's countdown reward module keeps its pool in ${s.rewardQuote}, not in ${named}: run it again with ${s.rewardQuote.toLowerCase() === String(net.wbnb).toLowerCase() ? 'no --quote' : `--quote ${s.rewardQuote}`}, or add --restart for a new one (its quote can never change)`, { module: s.module, rewardQuote: s.rewardQuote }) }
    }
    if (!cdSpec) return {}
    const want = await cdUnits(s.rewardQuote)
    if (want.failed) return want
    if (!sameConfig(s.cfg, want.config)) {
      const shown = formatCountdown(s, { symbol: want.units.symbol, decimals: want.units.decimals }, '')
      return { failed: fail(`this launch's countdown reward module is set up like this — ${JSON.stringify(shown.rules)} — not what the --cd-* flags say now: run it again with those, or add --restart for a new one (nothing in it can change after the clone)`, { module: s.module, onChain: shown.rules }) }
    }
    return want
  }

  // ---- countdown reward module: the token's address first (its final name, symbol, metadata and tax rates decide it),
  // then the module cloned for that address, at predict(dev, plan.salt), as the floor module. The create later uses the
  // same salt and metadata
  if (cdSpec && !created) {
    const quote = flag('quote') ? opt('quote') : net.wbnb
    if (!isAddress(quote ?? '')) return fail('--quote must be a 0x address', { got: quote ?? null })
    if (!plan?.salt) {
      const refused = await untrustedBuybackQuote(read, net, quote, 'countdown')
      if (refused) {
        const { error, ...extra } = refused
        return fail(error, extra)
      }
      const want = await cdUnits(quote)
      if (want.failed) return want.failed
      if ((await client.getCode({ address: cdSpec.factory }) ?? '0x') === '0x') {
        const env = testnet ? 'GANG_TESTNET_COUNTDOWN_FACTORY' : 'GANG_COUNTDOWN_FACTORY'
        return fail(`GangCountdownRewardFactory has no code at ${cdSpec.factory} on ${testnet ? 'the BSC testnet' : 'BSC mainnet'}: launch without --countdown-reward for now${process.env[env] ? ` (or fix ${env})` : ''}`, { factory: cdSpec.factory })
      }
      // --grad-reward with it: what its create would refuse is refused before the clone (gas, metadata fixed for good)
      if (flag('grad-reward')) {
        const gr = parseGradReward(opt, flag)
        if (gr.error) return fail(gr.error, { got: gr.got })
        const no = await gradLaunchCheck(read, net.pad, testnet, gr, cdSpec.factory)
        if (no) {
          const { error, ...extra } = no
          return fail(error, extra)
        }
      }
      const vctx = { ...net, client, read }
      const handler = await read(net.pad, FLOOR_PAD_ABI, 'taxHandler')
      const buyBps = Math.round(Number(opt('buy-tax')) * 100), sellBps = Math.round(Number(opt('sell-tax')) * 100)
      const probe = await mineToken(vctx, me, { args: [name, symbol, '', handler, buyBps, sellBps, false] }).catch((e) => fail('could not read the pad\'s token deployer (RPC error)', { detail: e.shortMessage || e.message.split('\n')[0], retry: 'same command again' }))
      if (!probe) return fail('--countdown-reward is not available on this pad yet: a countdown module is cloned for the address its token will have, and this pad does not create tokens at an address known in advance (its CREATE2 deployer is not on)', { pad: net.pad })
      const salt = `0x${randomBytes(32).toString('hex')}`
      const at = await read(cdSpec.factory, COUNTDOWN_FACTORY_ABI, 'predict', [me, salt])
      // dry-run with the probe's address before anything is uploaded: a clone that would fail publishes nothing
      const dry = await simulateCountdown(client, me, cdSpec.factory, COUNTDOWN_FACTORY_ABI, 'create', [probe.token, quote, want.config, salt])
      if (dry.failed) return out({ success: false, step: 'countdown-module', factory: cdSpec.factory, ...tag('countdown-module'), ...dry.failed })
      // the metadata now: its URL is part of the token's address, so it is fixed here and the create reuses it
      io.checkMeta()
      const logo = await io.resolveLogo()
      const meta = await io.resolveMeta({ name, symbol, logoURI: logo.logoURI })
      const tokenAt = await mineToken(vctx, me, { args: [name, symbol, meta.metaURI, handler, buyBps, sellBps, false] })
      const args = [tokenAt.token, quote, want.config, salt]
      const sim = await simulateCountdown(client, me, cdSpec.factory, COUNTDOWN_FACTORY_ABI, 'create', args)
      if (sim.failed) return out({ success: false, step: 'countdown-module', factory: cdSpec.factory, ...tag('countdown-module'), ...sim.failed })
      writePlan(key, {
        ...base, salt, splitter: at, factory: cdSpec.factory, module: 'countdown',
        countdown: { token: tokenAt.token, salt: tokenAt.salt, logoURI: logo.logoURI, ...(logo.uploaded && { uploaded: true }), metaURI: meta.metaURI, metadata: meta.metadata, buyBps, sellBps },
      })
      const data = encodeFunctionData({ abi: COUNTDOWN_FACTORY_ABI, functionName: 'create', args })
      const platformTaxPct = Number(await read(net.pad, PAD_ABI, 'PLATFORM_TAX_BPS').catch(() => 50n)) / 100
      const view = countdownCreateView({
        cfg: want.config, seed: want.seed, decimals: want.units.decimals, symbol: want.units.symbol || quote,
        buyTaxPct: Number(opt('buy-tax')), sellTaxPct: Number(opt('sell-tax')), platformTaxPct, dividendPct: Number(opt('dividend', '0')), defaults: want.notes,
      })
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: cdSpec.factory, data }, {
          step: 'countdown-module', chainId: Number(net.chainId), factory: cdSpec.factory, module: at,
          tokenWillBe: tokenAt.token, addressSuffix: 'abcd', metaURI: meta.metaURI, metadata: meta.metadata, logoURI: logo.logoURI,
          quote, quoteSymbol: want.units.symbol, countdown: view, permanent: true,
          note: `clones your countdown reward module (countdown-v1, listed as a tax recipient in the same tx) for the token this launch will create at ${tokenAt.token}: it can never serve another token. ${view.what}. ${view.permanent}. The token's name, symbol, tax rates and metadata are fixed from here too (they decide its address): changing any of them later needs --restart`,
        }, flag('calldata'), io.summarize),
        ...tag('countdown-module', { module: at, token: tokenAt.token, next: `${rerun}: it then builds the create, at that address, with the countdown module as the recipient` }),
      })
    }
    if (!plan.countdown) return fail('this launch\'s plan has no token address for its countdown reward module: add --restart', { module: plan.splitter })
    if ((await client.getCode({ address: plan.splitter }) ?? '0x') === '0x') {
      return out({
        success: false, ...tag('countdown-module', { module: plan.splitter }), error: 'the countdown reward module is not on chain yet',
        hint: `if the clone was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not, add --restart to build it again`,
      })
    }
    const s = await countdownRaw(read, plan.splitter, { factory: plan.factory, admin: net.handlerAdmin }).catch(() => undefined)
    if (s === undefined || (s && s.verified === null)) return fail('could not check this launch\'s countdown reward module against its factory (RPC error)', { module: plan.splitter, retry: 'same command again' })
    if (!s || s.verified !== true || s.dev.toLowerCase() !== me.toLowerCase() || s.token) {
      return fail('the module at this launch\'s address is not an unbound countdown reward module of this wallet: add --restart', { module: plan.splitter })
    }
    const checked = await checkCountdown(s, quote)
    if (checked.failed) return checked.failed
    const buyBps = Math.round(Number(opt('buy-tax')) * 100), sellBps = Math.round(Number(opt('sell-tax')) * 100)
    if (buyBps !== plan.countdown.buyBps || sellBps !== plan.countdown.sellBps) {
      return fail(`this launch's countdown reward module was cloned for a token with a ${plan.countdown.buyBps / 100}% buy / ${plan.countdown.sellBps / 100}% sell tax (the rates decide the token's address): run it again with those, or add --restart`, { module: plan.splitter, token: plan.countdown.token })
    }
  }

  // ---- claim bounty module (claim-burn-v1): cloned for one CREATE2 abcd token address before the create
  if (claimSpec && !created) {
    const quote = flag('quote') ? opt('quote') : net.wbnb
    if (!plan?.salt) {
      const refused = await untrustedBuybackQuote(read, net, quote, 'claim')
      if (refused) {
        const { error, ...extra } = refused
        return fail(error, extra)
      }
      if ((await client.getCode({ address: claimSpec.factory }) ?? '0x') === '0x') {
        const env = testnet ? 'GANG_TESTNET_CLAIM_FACTORY' : 'GANG_CLAIM_FACTORY'
        return fail(`GangClaimModuleFactory has no code at ${claimSpec.factory} on ${testnet ? 'the BSC testnet' : 'BSC mainnet'}${process.env[env] ? ` (fix ${env})` : ''}`, { factory: claimSpec.factory })
      }
      const vctx = { ...net, client, read }
      const handler = await read(net.pad, FLOOR_PAD_ABI, 'taxHandler')
      const buyBps = Math.round(Number(opt('buy-tax')) * 100), sellBps = Math.round(Number(opt('sell-tax')) * 100)
      const probe = await mineToken(vctx, me, { args: [name, symbol, '', handler, buyBps, sellBps, false] }).catch((e) => fail('could not read the pad\'s token deployer (RPC error)', { detail: e.shortMessage || e.message.split('\n')[0], retry: 'same command again' }))
      if (!probe) return fail('--claim-platform / --claim-target needs a pad with the CREATE2 (abcd) vanity deployer enabled', { pad: net.pad })
      const salt = `0x${randomBytes(32).toString('hex')}`
      const at = await read(claimSpec.factory, CLAIM_FACTORY_ABI, 'predict', [me, salt])
      if (claimSpec.payee !== zeroAddress && claimSpec.payee.toLowerCase() === at.toLowerCase()) {
        return fail('--claim-payee cannot be the claim module itself', { module: at })
      }
      const dry = await simulateClaim(client, me, claimSpec.factory, CLAIM_FACTORY_ABI, 'create', [probe.token, quote, claimSpec.platformId, claimSpec.targetIdHash, claimSpec.claimDuration, claimSpec.creatorBps, claimSpec.payee, salt])
      if (dry.failed) return out({ success: false, step: 'claim-module', factory: claimSpec.factory, ...tag('claim-module'), ...dry.failed })
      io.checkMeta()
      const logo = await io.resolveLogo()
      const meta = await io.resolveMeta({ name, symbol, logoURI: logo.logoURI })
      const tokenAt = await mineToken(vctx, me, { args: [name, symbol, meta.metaURI, handler, buyBps, sellBps, false] })
      const args = [tokenAt.token, quote, claimSpec.platformId, claimSpec.targetIdHash, claimSpec.claimDuration, claimSpec.creatorBps, claimSpec.payee, salt]
      const sim = await simulateClaim(client, me, claimSpec.factory, CLAIM_FACTORY_ABI, 'create', args)
      if (sim.failed) return out({ success: false, step: 'claim-module', factory: claimSpec.factory, ...tag('claim-module'), ...sim.failed })
      writePlan(key, {
        ...base, salt, splitter: at, factory: claimSpec.factory, module: 'claim',
        claim: { token: tokenAt.token, salt: tokenAt.salt, logoURI: logo.logoURI, ...(logo.uploaded && { uploaded: true }), metaURI: meta.metaURI, metadata: meta.metadata, buyBps, sellBps, platform: claimSpec.platformSlug, target: claimSpec.normalized, targetIdHash: claimSpec.targetIdHash },
      })
      const data = encodeFunctionData({ abi: CLAIM_FACTORY_ABI, functionName: 'create', args })
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: claimSpec.factory, data }, {
          step: 'claim-module', chainId: Number(net.chainId), factory: claimSpec.factory, module: at,
          tokenWillBe: tokenAt.token, addressSuffix: 'abcd', metaURI: meta.metaURI, metadata: meta.metadata, logoURI: logo.logoURI,
          quote, platform: claimSpec.platformSlug, target: claimSpec.normalized, targetIdHash: claimSpec.targetIdHash,
          claimDays: claimSpec.claimDays, creatorBps: claimSpec.creatorBps, claimUrl: claimSpec.claimUrl, permanent: true,
          note: `clones your claim-burn-v1 bounty module for ${claimSpec.platformLabel} (${claimSpec.normalized}) at ${at} targeting ${tokenAt.token}. Target can claim with any BSC wallet (no Agent ID required) within ${claimSpec.claimDays} days after graduation; if unclaimed, 100% auto buybacks & burns. Share check: ${claimSpec.claimUrl}`,
        }, flag('calldata'), io.summarize),
        ...tag('claim-module', { module: at, token: tokenAt.token, next: `${rerun}: it then builds the create, at that address, with the claim module as the recipient` }),
      })
    }
    if (!plan.claim) return fail('this launch\'s plan has no token address for its claim module: add --restart', { module: plan.splitter })
    if ((await client.getCode({ address: plan.splitter }) ?? '0x') === '0x') {
      return out({
        success: false, ...tag('claim-module', { module: plan.splitter }), error: 'the claim module is not on chain yet',
        hint: `if the clone was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not, add --restart to build it again`,
      })
    }
    const s = await claimOf(read, plan.splitter)
    if (!s || s.dev.toLowerCase() !== me.toLowerCase() || s.bound) {
      return fail('the module at this launch\'s address is not an unbound claim bounty module of this wallet: add --restart', { module: plan.splitter })
    }
    if (
      s.platform !== claimSpec.platformId ||
      s.targetIdHash.toLowerCase() !== claimSpec.targetIdHash.toLowerCase() ||
      s.claimDays !== claimSpec.claimDays ||
      s.creatorBps !== claimSpec.creatorBps
    ) {
      return fail('this launch\'s claim module was cloned with different target / duration / creator-bps terms: re-run with the same --claim-* flags, or add --restart for a new module and token', { module: plan.splitter })
    }
    const buyBps = Math.round(Number(opt('buy-tax')) * 100), sellBps = Math.round(Number(opt('sell-tax')) * 100)
    if (buyBps !== plan.claim.buyBps || sellBps !== plan.claim.sellBps) {
      return fail(`this launch's claim module was cloned for a token with a ${plan.claim.buyBps / 100}% buy / ${plan.claim.sellBps / 100}% sell tax: run it again with those, or add --restart`, { module: plan.splitter, token: plan.claim.token })
    }
  }

  // ---- promoter pool module: cloned for the dev before the create, at predict(dev, plan.salt)
  if (poolMod && !created) {
    if (!plan?.salt) {
      const refused = await untrustedBuybackQuote(read, net, flag('quote') ? opt('quote') : net.wbnb, 'promote')
      if (refused) {
        const { error, ...extra } = refused
        return fail(error, extra)
      }
      if ((await client.getCode({ address: poolMod.factory }) ?? '0x') === '0x') {
        return fail(`GangPromotePoolModuleFactory has no code at ${poolMod.factory} on ${testnet ? 'the BSC testnet' : 'BSC mainnet'}: name a recipient with --recipient for now (the share then stays on the curve)`)
      }
      const salt = `0x${randomBytes(32).toString('hex')}`
      const at = await read(poolMod.factory, POOL_FACTORY_ABI, 'predict', [me, salt])
      const sim = await simulatePool(client, me, poolMod.factory, POOL_FACTORY_ABI, 'create', [salt])
      if (sim.failed) return out({ success: false, step: 'promote-module', factory: poolMod.factory, ...tag('promote-module'), ...sim.failed })
      writePlan(key, { ...base, salt, splitter: at, factory: poolMod.factory, module: 'promote' })
      const data = encodeFunctionData({ abi: POOL_FACTORY_ABI, functionName: 'create', args: [salt] })
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: poolMod.factory, data }, {
          step: 'promote-module', chainId: Number(net.chainId), factory: poolMod.factory, module: at,
          note: 'clones your promoter pool module (listed as a tax recipient in the same tx). The token\'s promoter terms, set at the create, decide how much of the recipient\'s part it escrows for promoters; the rest is pushed to you. PERMANENT once the token names it: a token has one recipient',
        }, flag('calldata'), io.summarize),
        ...tag('promote-module', { module: at, next: `${rerun}: it then builds the create with the module as the recipient` }),
      })
    }
    if ((await client.getCode({ address: plan.splitter }) ?? '0x') === '0x') {
      return out({
        success: false, ...tag('promote-module', { module: plan.splitter }), error: 'the promoter pool module is not on chain yet',
        hint: `if the clone was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not, add --restart to build it again`,
      })
    }
    const s = await poolOf(read, (a) => client.getCode({ address: a }), plan.splitter, plan.factory)
    if (!s || s.dev.toLowerCase() !== me.toLowerCase() || s.token) {
      return fail('the module at this launch\'s address is not an unbound promoter pool module of this wallet: add --restart', { module: plan.splitter })
    }
  }

  // ---- create
  if (!created) {
    // a floor module is cloned for one token address: its create is never built without the salt and metadata that give it
    if (PINNED[plan?.module] && !pinnedOf(plan)) return fail(`this launch's plan has no token address for its ${PINNED[plan.module]}: add --restart`, { module: plan.splitter })
    const startCount = (await read(net.pad, PAD_ABI, 'tokenCount')).toString()
    const createIo = {
      ...io,
      ...argsWith(io, plan?.splitter ? { recipient: plan.splitter } : {}, LAUNCH_FLAGS),
      // the module this launch cloned and will bind: runV3 tells it from a --recipient someone typed
      ...(plan?.module === 'promote' && { launchPoolModule: plan.splitter }),
      // a floor module is cloned for one token address: the create must use the salt and metadata that give it
      ...(pinnedOf(plan) && { launchFloor: { ...pinnedOf(plan), noun: PINNED[plan.module] } }),
      out: (o) => {
        // the plan starts with the create tx itself: a wrap / approve step before it (or a failed preview) leaves none,
        // so the next run builds the create again
        const built = o.success && o.step === 'create'
        if (built) writePlan(key, { ...base, ...(kind === 'v3' && { agentWindow: awMinutes }), ...(plan?.splitter && { salt: plan.salt, splitter: plan.splitter, factory: plan.factory, ...(plan.module && { module: plan.module }), ...(plan.floor && { floor: plan.floor }), ...(plan.countdown && { countdown: plan.countdown }) }), startCount })
        const after = steps[steps.indexOf(kind === 'v3' ? 'create' : 'create (dev shares included)') + 1]
        return out({
          ...o,
          // 2.0: the creator fee is the dev's own, not the module's
          // the same create as before (the same salt): if the first one was executed and is still on its way, a second can only revert
          ...(rebuilt && built && { warning: 'this launch built this create before and its token is not on chain yet. If that create was executed, wait for it and run the command again — executing this one too can only revert (the address would be taken) and costs its gas. If it was never executed, execute this one: it is the same create, at the same address' }),
          ...(o.creatorFee && mod && { creatorFee: `${o.creatorFee} ${notThroughModule(MODULE_NAMES[mod], { at: mod === 'promote' ? undefined : plan?.splitter, net: testnet ? ' --testnet' : '', kind: mod })}` }),
          ...tag('create', built ? { next: `${rerun}: it finds the new token and continues with ${after ?? 'nothing'}` } : o.success ? { next: `${rerun}: it then builds the create` } : {}),
        })
      },
    }
    if (kind === 'v3') return runV3('create', { ...createIo, notes: padNotes('v3', 'create') })
    return runFair('create', { ...createIo, notes: padNotes('fair', 'create') })
  }

  // ---- the token this plan created: kept in the plan once found, else looked up from the pad's list since the plan
  let token = plan.token ?? null
  if (!token && pinnedOf(plan)) {
    // read above: this wallet's token is at the address the module was cloned for
    token = pinnedOf(plan).token
    plan = { ...plan, token }
    writePlan(key, plan)
  }
  if (!token) {
    const count = Number(await read(net.pad, PAD_ABI, 'tokenCount'))
    for (let i = Number(plan.startCount); i < count && !token; i++) {
      const t = await read(net.pad, PAD_ABI, 'allTokens', [BigInt(i)])
      const k = Number(await read(net.pad, PAD_ABI, 'kindOf', [t]))
      const creator = k === 1 ? (await read(net.pad, PAD_ABI, 'curves', [t]))[0] : k === 2 ? (await read(net.pad, PAD_ABI, 'sales', [t]))[0] : zeroAddress
      if (creator.toLowerCase() !== me.toLowerCase()) continue
      if ((await read(t, ERC20_ABI, 'symbol')) === symbol) token = t
    }
    if (token) {
      plan = { ...plan, token }
      writePlan(key, plan)
    }
  }
  if (!token) {
    return out({
      success: false, ...tag('create'), error: 'no token from this launch yet',
      hint: `if the create was executed, wait for it to land and ${rerun.replace(' after executing it', '')}; if it was not (or its preview failed), add --restart to build the create again`,
    })
  }

  // a launch keeps the terms it began with: the create is never redone by a changed flag
  if (flag('promote') && kind === 'v3') {
    const want = parsePromote(opt('promote'), opt('promote-days'))
    // only a revert means no terms: after an RPC error, "add --restart" would make a second token for nothing
    const [share, window] = await read(net.pad, PROMOTE_PAD_ABI, 'promoteOf', [token]).catch((e) => {
      if (promoteRevertOf(e)) return [0, 0]
      return fail('could not read this launch\'s promoter terms (RPC error)', { token, retry: 'same command again' })
    })
    if (Number(share) !== want.shareBps || Number(window) !== want.window) {
      return fail(`this launch's token has ${Number(share) ? `a ${Number(share) / 100}% promoter share for ${Number(window) / 86_400} days` : 'no promoter terms'}, fixed at its create: run it again without changing them, or add --restart for a new token`, { token })
    }
  }

  // a launch keeps the agent window its create was built with: a changed --agent-window after the create is refused (left
  // out, the token goes on as it was created). The pad's openAt says whether the token has one; the plan, how long
  if (flag('agent-window') && kind === 'v3') {
    const openAt = await read(net.pad, AGENT_WINDOW_ABI, 'agentOpenAt', [token]).then(Number).catch((e) => {
      if (missingRead(e)) return 0
      return fail('could not read this launch\'s agent window (RPC error)', { token, retry: 'same command again' })
    })
    const had = openAt ? (plan.agentWindow || null) : 0
    if (!openAt || (had !== null && had !== awMinutes)) {
      return fail(`this launch's token has ${openAt ? (had ? windowWords(had) : 'an agent window') : 'no agent window'}, fixed at its create: run it again without changing it, or add --restart for a new token`, { token, ...(openAt && { openAt: new Date(openAt * 1000).toISOString() }) })
    }
  }

  // a launch keeps the cap terms it began with: after the create too, a changed --tax-cap / --tax-cap-share / --split /
  // --after-cap is refused (left out, the plan's module is bound as it is), and the bind shows what the module holds
  let cappedNow = null
  if (plan.module === 'capped' && plan.splitter && !plan.done) {
    cappedNow = await cappedOf(read, plan.splitter, { wbnb: net.wbnb, pad: net.pad, ref: `--token ${token}${testnet ? ' --testnet' : ''}` }).catch(() => null)
    if (!cappedNow) return fail('could not read this launch\'s capped recipient (RPC error?)', { module: plan.splitter, retry: 'same command again' })
    if (capped) {
      const checked = await checkCapped(cappedNow, null)
      if (checked.failed) return checked.failed
    }
  }

  // a launch keeps the floor terms it began with, and its token is the one the module was cloned for
  let floorNow = null
  if (plan.module === 'floor' && plan.splitter && !plan.done) {
    floorNow = await floorOf(read, plan.splitter, { wbnb: net.wbnb, pad: net.pad, factory: plan.factory, ref: `--token ${token}${testnet ? ' --testnet' : ''}` }).catch(() => null)
    if (!floorNow || floorNow.verified === null) return fail('could not read this launch\'s floor module (RPC error?)', { module: plan.splitter, retry: 'same command again' })
    if (floorNow.verified !== true) return fail('this launch\'s module is not one GangFloorModuleFactory made: nothing more is built for it', { module: plan.splitter })
    if (floorNow.floorToken.toLowerCase() !== token.toLowerCase()) {
      return fail('the token this launch created is not at the address its floor module was cloned for: the module can never be bound to it, and the tax it pays there waits for a token that does not exist. Do not promote this token as a floor token', { token, floorToken: floorNow.floorToken, module: plan.splitter })
    }
    if (floor) {
      const checked = await checkFloor(floorNow, null)
      if (checked.failed) return checked.failed
    }
  }

  // a launch keeps the countdown settings it began with, and its token is the one the module was cloned for
  let cdNow = null
  if (plan.module === 'countdown' && plan.splitter && !plan.done) {
    cdNow = await countdownRaw(read, plan.splitter, { factory: plan.factory, admin: net.handlerAdmin }).catch(() => null)
    if (!cdNow || cdNow.verified === null) return fail('could not read this launch\'s countdown reward module (RPC error?)', { module: plan.splitter, retry: 'same command again' })
    if (cdNow.verified !== true) return fail('this launch\'s module is not one GangCountdownRewardFactory made: nothing more is built for it', { module: plan.splitter })
    if (cdNow.rewardToken.toLowerCase() !== token.toLowerCase()) {
      return fail('the token this launch created is not at the address its countdown reward module was cloned for: the module can never be bound to it, and the tax this token pays there feeds another token\'s pool. Do not promote this token as a countdown token', { token, rewardToken: cdNow.rewardToken, module: plan.splitter })
    }
    if (countdown) {
      const checked = await checkCountdown(cdNow, null)
      if (checked.failed) return checked.failed
    }
  }

  // later steps carry no note (it went on the create) and take the token from the plan
  const stepIo = (over) => ({ ...io, ...argsWith(io, { ...over, token }, [...LAUNCH_FLAGS, ...NOTE_FLAGS, 'name', 'symbol']) })
  const bal = await read(token, ERC20_ABI, 'balanceOf', [me])
  const isSplit = plan.module === 'split'
  const isLp = plan.module === 'lp'
  const isCombo = plan.module === 'combo'
  const isCapped = plan.module === 'capped'
  const isPromote = plan.module === 'promote'
  const isFloor = plan.module === 'floor'
  const isClaim = plan.module === 'claim'
  const isCountdown = plan.module === 'countdown'
  const buybackState = () => (plan.splitter && !isSplit && !isLp && !isCombo && !isCapped && !isPromote && !isFloor && !isClaim && !isCountdown ? splitterOf(read, plan.splitter) : null)
  const countdownState = async () => {
    if (!plan.splitter || !isCountdown) return null
    const raw = await countdownRaw(read, plan.splitter, { factory: plan.factory, admin: net.handlerAdmin, me, getBlock: () => client.getBlock() })
    if (!raw) return null
    const hidden = countdownShown(raw, token)
    if (hidden) return hidden
    return formatCountdown(raw, await quoteUnits(read, raw.rewardQuote), `--token ${token}${testnet ? ' --testnet' : ''}`)
  }
  const cappedState = () => (plan.splitter && isCapped ? cappedOf(read, plan.splitter, { wbnb: net.wbnb, pad: net.pad, ref: `--token ${token}${testnet ? ' --testnet' : ''}` }) : null)
  const floorState = () => (plan.splitter && isFloor ? floorOf(read, plan.splitter, { wbnb: net.wbnb, pad: net.pad, factory: plan.factory, ref: `--token ${token}${testnet ? ' --testnet' : ''}` }) : null)
  const comboState = () => (plan.splitter && isCombo ? comboOf(read, plan.splitter, { wbnb: net.wbnb, pad: net.pad, ref: `--token ${token}${testnet ? ' --testnet' : ''}` }) : null)
  const lpState = () => (plan.splitter && isLp ? lpOf(read, plan.splitter, { pad: net.pad }) : null)
  const splitState = () => (plan.splitter && isSplit ? splitOf(read, plan.splitter, { wbnb: net.wbnb, ref: `--token ${token}${testnet ? ' --testnet' : ''}` }) : null)

  // ---- done: the report only, whatever happened to the balance or the bond since
  const report = async () => {
    const done = {
      success: true, ...tag('done', { token, again: 'this launch is done; running the command again only reports it. Another token with the same name / symbol: add --restart' }),
      token, name, symbol, devBalance: formatUnits(bal, 18), chainId: Number(net.chainId),
    }
    const bb = await buybackState()
    if (bb) done.buyback = bb
    const sp = await splitState()
    if (sp) done.split = sp
    const lps = await lpState()
    if (lps) done.lp = lps
    const cs = await comboState()
    if (cs) done.combo = cs
    const cps = await cappedState()
    if (cps) done.capped = cps
    const fls = await floorState()
    // a done launch reports its module as anyone would see it: unchecked or unverified, only the warning
    if (fls) done.floor = floorShown(fls, token)
    const cds = await countdownState()
    if (cds) done.countdown = cds
    if (plan.splitter && isClaim) {
      const cls = await claimOf(read, plan.splitter)
      if (cls) done.claimBounty = { ...cls, ...(plan.claim?.platform && { platformSlug: plan.claim.platform, target: plan.claim.target, claimUrl: `https://gang.fun/claim/${plan.claim.platform}/${plan.claim.target}` }) }
    }
    if (plan.splitter && isPromote) done.promote = { module: plan.splitter, next: `gang promote status --token ${token}${testnet ? ' --testnet' : ''}`, note: `your part of the pool tax comes two ways: pushed to you at once, and what the escrow holds for trades with no promoter, which stays in the module until you claim it: gang promote claim-pool --token ${token}${testnet ? ' --testnet' : ''}` }
    // 2.0: where the creator fee of a V3 token is claimed (and that a module does not get it)
    const share = kind === 'v3' ? await creatorFeeShareOf({ chainId: net.chainId, pad: net.pad, read }).catch(() => null) : null
    if (share != null) {
      const [promoterShare] = await read(net.pad, PROMOTE_PAD_ABI, 'promoteOf', [token]).catch(() => [0])
      done.creatorFee = `${share / 100}% of the 1% curve fee is kept for you, the creator${Number(promoterShare) ? `, less the ${Number(promoterShare) / 100}% of it you gave promoters on their bound wallets' trades` : ''}: ${claimCmd(token, testnet ? ' --testnet' : '')}${plan.splitter ? `. ${notThroughModule(MODULE_NAMES[planMod], { token, at: isPromote ? undefined : plan.splitter, net: testnet ? ' --testnet' : '', kind: planMod })}` : ''}`
    }
    if (!bond) return out({ ...done, note: `launched: gang ${kind} info --token ${token}${testnet ? ' --testnet' : ''}` })
    return runBond('status', { ...stepIo({}), out: (o) => out({ ...done, bondStatus: o, note: `launched and bonded: gang bond status --token ${token}${testnet ? ' --testnet' : ''}` }) })
  }
  if (plan.done) return report()

  // ---- bind the splitter / split module / LP splitter / combined or capped recipient to the token (anyone may; the launch does it right after the create)
  if (plan.splitter) {
    const abi = isPromote ? POOL_ABI : isCountdown ? COUNTDOWN_ABI : isClaim ? CLAIM_ABI : isFloor ? FLOOR_ABI : isCapped ? CAPPED_ABI : isCombo ? COMBO_ABI : isSplit ? SPLIT_ABI : isLp ? LP_ABI : SPLITTER_ABI
    const bound = await read(plan.splitter, abi, 'token')
    if (bound === zeroAddress) {
      const sim = await (isPromote ? simulatePool : isCountdown ? simulateCountdown : isClaim ? simulateClaim : isFloor ? simulateFloor : isCapped ? simulateCapped : isCombo ? simulateCombo : isSplit ? simulateSplit : isLp ? simulateLp : simulateCall)(client, me, plan.splitter, abi, 'bind', [token])
      if (sim.failed) return out({ success: false, step: 'bind', ...tag('bind', { token }), ...sim.failed })
      const data = encodeFunctionData({ abi, functionName: 'bind', args: [token] })
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: plan.splitter, data }, {
          step: 'bind', chainId: Number(net.chainId), token, ...(isSplit || isCombo || isCapped || isPromote || isFloor || isClaim || isCountdown ? { module: plan.splitter } : { splitter: plan.splitter }),
          ...(isFloor && floorNow && {
            redeemFeePct: floorNow.redeemFeePct, cap: floorNow.cap, payPct: floorNow.payPct,
            payees: floorNow.payees.map(({ index, payee, pctOfPayees, pctOfRecipientUntilCap }) => ({ index, payee, pctOfPayees, pctOfRecipientUntilCap })),
            permanent: true, floor: FLOOR_NOTE,
          }),
          ...(isCapped && cappedNow && {
            cap: cappedNow.cap, payPct: cappedNow.payPct, untilCap: cappedNow.split.untilCap, afterCap: cappedNow.split.afterCap,
            payees: cappedNow.payees.map(({ index, payee, pctOfPayees, pctOfRecipientUntilCap }) => ({ index, payee, pctOfPayees, pctOfRecipientUntilCap })),
            permanent: true, covers: COVERAGE_NOTE,
          }),
          note: isPromote
            ? 'ties the promoter pool module to this token for good, reading its promoter terms. It must happen before graduation: a token bound later has no pool share'
            : isCountdown
            ? 'binds the countdown reward module to the token it was cloned for (it takes no other). Nothing is funded, counted or paid before this. From graduation on, buys through the module count (gang buy does that by default)'
            : isFloor
            ? `binds the floor module to the token it was cloned for (it takes no other). Nothing is split or redeemed before this. What it holds, fixed for good: ${floorNow ? floorLine({ cap: floorNow.cap?.amount, symbol: floorNow.quoteSymbol ?? floorNow.floorQuote, payBps: floorNow.payBps, redeemFeeBps: floorNow.redeemFeeBps, payees: floorNow.payees.map((p) => p.payee), shares: floorNow.payees.map((p) => p.bps) }) : 'gang floor status'}`
            : isCapped
            ? `ties the capped recipient to this token for good: its quote must be the cap's, its pair is where the buy-backs and liquidity go (from graduation on). Nothing is split or counted against the cap before this. What it holds, fixed for good: ${cappedNow ? cappedLine({ cap: cappedNow.cap.amount, symbol: cappedNow.cap.symbol ?? cappedNow.cap.quote, payBps: cappedNow.payBps, buybackOfRestBps: cappedNow.buybackOfRestBps, payees: cappedNow.payees.map((p) => p.payee), shares: cappedNow.payees.map((p) => p.bps) }) : 'gang capped status'}`
            : isCombo
            ? 'ties the combined recipient to this token for good: its quote is what gets split, and its pair is where the buy-backs and liquidity go (from graduation on). Nothing is split before this'
            : isSplit
            ? 'ties the split module to this token for good: the keeper then splits its quote among the payees'
            : isLp
              ? 'ties the LP splitter to this token for good: its pair is where the liquidity goes (from graduation on)'
              : 'ties the splitter to this token for good (what it buys back and burns)',
        }, flag('calldata'), io.summarize),
        ...tag('bind', { token, next: `${rerun}${cdSpec?.seed ? ': it continues with the seed' : devBuy ? ': it continues with the dev buy' : bond ? ': it continues with the bond' : ': the launch is then done'}` }),
      })
    }
    if (bound.toLowerCase() !== token.toLowerCase()) {
      return out({ success: false, ...tag('bind', { token }), error: `the ${isPromote ? 'promoter pool module' : isCountdown ? 'countdown reward module' : isFloor ? 'floor module' : isCapped ? 'capped recipient' : isCombo ? 'combined recipient' : isSplit ? 'split module' : isLp ? 'LP splitter' : 'splitter'} is bound to another token`, [isSplit || isCombo || isCapped || isPromote || isFloor || isCountdown ? 'module' : 'splitter']: plan.splitter, boundTo: bound })
    }
  }

  // ---- the countdown pool's seed (--cd-seed): approve (wrap first for WBNB), then fund. Read from the module's own books,
  // never from logs (a public node can silently leave some out): what it holds for buyers (pot + reserved + credited;
  // not the dev's part, which anyone's claimDev lowers) is recorded when the seed stage begins. Before graduation nothing else moves those books but a fund (or a
  // stray transfer that a call books, which also lands in the pool), and nothing takes from them: held − that base ≥
  // the seed means it landed, less means it did not. After graduation the tax moves them too, so an unconfirmed seed is
  // never decided (or funded again) there
  if (isCountdown && cdSpec?.seed && !plan.seeded) {
    const cdRaw = await countdownRaw(read, plan.splitter, { factory: plan.factory, admin: net.handlerAdmin })
    if (!cdRaw || cdRaw.verified !== true || cdRaw.partial) return fail('could not read this launch\'s countdown reward module (RPC error?)', { module: plan.splitter, retry: 'same command again' })
    const want = await cdUnits(cdRaw.rewardQuote)
    if (want.failed) return want.failed
    const sym = want.units.symbol || cdRaw.rewardQuote
    const amount = formatUnits(want.seed, want.units.decimals)
    const fq = (x) => `${formatUnits(x, want.units.decimals)} ${sym}`
    if (plan.seedAmount && BigInt(plan.seedAmount) !== want.seed) {
      return fail(`this launch's seed is ${fq(BigInt(plan.seedAmount))}, not the ${amount} --cd-seed says now: run it again with that amount (a seed is added once)`, { module: plan.splitter })
    }
    const held = BigInt(cdRaw.pot) + BigInt(cdRaw.reservedTotal) + BigInt(cdRaw.claimTotal)
    const graduated = (await read(net.pad, PAD_ABI, 'curves', [token]))[6]
    const UNDECIDED = 'the token graduated before this launch saw its seed land: from graduation the pool tax moves the module\'s books too, so whether the seed landed can no longer be read from them, and no second fund is built on a guess. Check the fund tx with gang tx --hash <hash>; drop --cd-seed to finish the launch'
    if (plan.seedBase === undefined) {
      if (graduated) return fail(UNDECIDED, { module: plan.splitter })
      plan = { ...plan, seedAmount: String(want.seed), seedBase: String(held) }
      writePlan(key, plan)
    }
    if (graduated) return fail(UNDECIDED, { module: plan.splitter, held: fq(held), base: fq(BigInt(plan.seedBase)) })
    const arrived = held - BigInt(plan.seedBase)
    if (arrived < want.seed) {
      // a fund still on its way: never a second one beside it
      const [mined, pending] = await Promise.all([client.getTransactionCount({ address: me, blockTag: 'latest' }), client.getTransactionCount({ address: me, blockTag: 'pending' })])
      if (pending > mined) return fail('a tx of this wallet is still pending: wait for it to land, then run the same command again (no second fund is built beside it)', { wallet: me, retry: 'same command again' })
      // a fund preview was built before: a second one only on an explicit --cd-seed-again (the first may still be waiting
      // for approval in the Binance App, where approving both would add the seed twice)
      if (plan.seedAt && !flag('cd-seed-again')) {
        return fail(`this launch built a fund of the seed before, and the module's books do not show it yet (${fq(arrived)} of ${amount} arrived since the seed stage began; no tx of this wallet is pending). That fund may still be waiting for approval in the Binance App: approve only one. If it was never sent or it failed, run the same command with --cd-seed-again to build a new one`, { module: plan.splitter, hint: 'check the Binance App first; approve only one fund' })
      }
      const sctx = { chainId: net.chainId, wbnb: net.wbnb, client, read }
      const pre = await fundingStep(sctx, { me, token: cdRaw.rewardQuote, need: want.seed, spender: plan.splitter, sym, approveStep: 'approve-quote' }, flag('calldata'), io.summarize)
      if (pre) {
        return out({ ...pre, ...tag('seed', { token, ...(pre.success !== false && { next: `${rerun}: it then builds the fund` }) }), ...(pre.success !== false && { why: `the countdown pool's seed (${amount} ${sym}) is pulled by the module in the next step` }) })
      }
      const sim = await simulateCountdown(client, me, plan.splitter, COUNTDOWN_ABI, 'fund', [want.seed])
      if (sim.failed) return out({ success: false, step: 'seed', ...tag('seed', { token }), ...sim.failed })
      const again = !!plan.seedAt
      plan = { ...plan, seedAt: Date.now() }
      writePlan(key, plan)
      const data = encodeFunctionData({ abi: COUNTDOWN_ABI, functionName: 'fund', args: [want.seed] })
      return out({
        ...step({ chainId: net.chainId }, { from: me, to: plan.splitter, data }, {
          step: 'seed', chainId: Number(net.chainId), token, module: plan.splitter, amount, quote: sym,
          ...(again && { warning: `--cd-seed-again: a second fund of the seed (the books show ${fq(arrived)} of ${amount} arrived; no tx of this wallet is pending). If the earlier one is still waiting for approval in the Binance App, approve only one of them` }),
          note: `adds ${amount} ${sym} to the countdown reward pool, all of it for the buyers: it never comes back to you, and you take no part of it (your dev % applies to the tax only)`,
        }, flag('calldata'), io.summarize),
        ...tag('seed', { token, next: `${rerun}${devBuy ? ': it continues with the dev buy' : bond ? ': it continues with the bond' : ': the launch is then done'}` }),
      })
    }
    plan = { ...plan, seeded: true, seededText: fq(arrived) }
    writePlan(key, plan)
  }

  // ---- V3 dev buy (a 打新 dev already holds its shares' tokens)
  if (devBuy && bal === 0n) {
    return runV3('buy', {
      ...stepIo({ amount: devBuy }), out: withTag('dev-buy', { token, next: `${rerun}${bond ? ': it continues with the bond' : ': the launch is then done'}` }),
      notes: padNotes('v3', 'buy', { note: null }),
    })
  }

  // ---- bond
  if (bond) {
    const b = await read(bondAddress(testnet), BOND_ABI, 'bondOf', [token])
    if (Number(b.round) === 0) {
      const hold = bond.hold === 'all' ? formatUnits(bal, 18) : bond.hold
      return runBond('post', {
        ...stepIo({ amount: bond.amount, hold, days: bond.days, cover: undefined }),
        out: withTag('bond', { token, next: `${rerun}: it reports the launch` }),
      })
    }
  }

  // ---- every step done: mark the plan, so later runs only report (never a second buy, bond or create)
  writePlan(key, { ...plan, done: true })
  return report()
}
