import { createTransport, encodeFunctionData, http, parseAbi, zeroAddress } from 'viem'
import { bsc, bscTestnet } from 'viem/chains'

/**
 * GangLaunchpad (contract merge, 2026-10-27): V3 tax tokens (bonding curve) and 打新 (fair-mint) sales live on ONE pad —
 * one address, one state, one tax handler, one GangRouter. `gang v3` and `gang fair` both talk to it; `kindOf(token)`
 * on the pad says which kind a token is (0 = not this pad's, 1 = V3 curve, 2 = 打新, 3 = 铸币飞轮: on 3.0 only, see
 * fly.js; 4 = a curve that graduates into GangSwap: on 3.0 only, see gangswap.js). The two `create` overloads keep their old selectors, so each command keeps its own ABI fragment.
 *
 * Each network may have several generations of this pad (GANG_GENS: 3.0, 2.0, 1.0, 2.0 金库版); kindOf on each tells which one has a token.
 *
 * Env (new name first; the old per-command names still work as aliases). The contracts set the create target (gangGens):
 *   mainnet: GANG_PAD (aliases GANG_V3_PAD / GANG_FAIR_PAD), GANG_ROUTER, GANG_BOND, GANG_SPLITTER_FACTORY,
 *            GANG_SPLIT_FACTORY, GANG_LP_FACTORY, GANG_PROMOTE_POOL_FACTORY, GANG_RPC_URL
 *   testnet: GANG_TESTNET_PAD (aliases GANG_V3_TESTNET_PAD / GANG_FAIR_TESTNET_PAD),
 *            GANG_TESTNET_ROUTER (alias GANG_ROUTER_TESTNET), GANG_TESTNET_BOND, GANG_TESTNET_SPLITTER_FACTORY,
 *            GANG_TESTNET_SPLIT_FACTORY, GANG_TESTNET_LP_FACTORY, GANG_TESTNET_PROMOTE_POOL_FACTORY,
 *            GANG_TESTNET_RPC_URL (aliases GANG_V3_TESTNET_RPC_URL / GANG_FAIR_TESTNET_RPC_URL)
 * An RPC variable takes one URL or a comma-separated list; set, it replaces the public nodes below.
 */

/**
 * 2.0 金库版 (GangVaultLaunchpad): 2.0 whose only create is createWithVault, binding the token to a listed lock vault.
 * Listed last on each network, so it is never the target of a plain create; gang create --vault picks it.
 */
export const VAULT_GEN = '2.0-vault'

/**
 * GangLaunchpad 3.0 (docs/SPEC-GANG-LAUNCHPAD-3-2026-11-03.md): one permanent, upgradeable pad (a proxy) with 2.0's
 * rules, functions and events (same selectors), plus tokenVersionOf (the rule set each token was created under) and a
 * four.meme-shaped aggregator entry. An upgrade may add the vault mode (spec §9: createWithVault, vaultOf, lockedOf on
 * the same address): vaultModeOf asks the pad, so this CLI follows the upgrade without a new release. Since 2026-11-04 it
 * also has the 铸币飞轮 mode (spec §10, kind 3; fly.js), and gated 打新 sales trade through the entry (spec §2, §3). This
 * CLI does not trade through the entry: it mints and sells back on the pad, or through the GangRouter.
 */
export const PAD3_GEN = '3.0'

export const GANG_QUOTE = {
  mainnet: '0x0c6302401aa5325c2e36f170f52c00b1d220b405',
  testnet: '0x976f358746094c908f5dd7e1870e97b85c314212',
}

/**
 * GangLaunchpad generations on each network, newest first (2.0 金库版 aside: always last, see VAULT_GEN). A create goes to
 * the first; a token already out stays on the pad that created it and is served with that generation's GangRouter,
 * GangBond and module factories (each of them is bound to one pad). 2.0 (docs/SPEC-CURVE-CREATOR-FEE-2026-10-31.md) has
 * the same V3 curves and 打新 sales, and keeps 70% of the 1% curve fee for the token's creator (creatorFeeOf /
 * claimCreatorFee); a 1.0 pad has neither. 3.0 (PAD3_GEN) keeps 2.0's rules on one upgradeable address.
 */
export const GANG_GENS = {
  mainnet: [
    // 2026-11-03, proxy block 131404298: 3.0 (docs/MAINNET-GANG-LAUNCHPAD-3-2026-11-03.md), the permanent address. Its own
    // GangRouter, tax handler (owned by its GangHandlerAdmin 0xC833…Af76), GangBond and the four module factories, all
    // bound to this proxy (docs/MAINNET-GANG-LAUNCHPAD-3-MODULES-2026-11-03.md). Vault mode since the Safe's upgrade at
    // block 131454282 (implementation 0x88A4…028D, Pad3Module 0xa712…409A); vaultModeOf reads it from the pad. 铸币飞轮 mode
    // and 打新 through the entry since 2026-11-04 (fly tax handler 0x7De9…3ba0, vault core 0x9d90…767E, deployer 0x2C95…072E).
    // Promoter share since the Safe's upgrade at block 132216700 (implementation 0xB06D…F7a4, Pad3Module 0x4E7E…bd6c)
    {
      gen: PAD3_GEN, pad: '0x2bEbED4be8c8F46C17776C71D7a6A45dbC5CAB29', router: '0xec9717E5C68b9F18fA76D3961C9Cd7e67b5E61e7',
      bond: '0x830b38F695Ca1bCbdD313CD5AA5943e2125Be9D6', splitterFactory: '0xc1282e7Fd3DFa5e00e74E9EbF8c54fFfB5763194',
      splitFactory: '0x904D4498a9257E4d7638afEbB95A1162cB2171f2', lpFactory: '0x98C506F0F4762F9d1Ec96C27499CE8B7e5981752',
      comboFactory: '0x20188054dE31De844df205712768852BdeD3eA39',
      // capped-v1, 2026-11-08, block 132418984; the Safe allowed it on GangHandlerAdmin at block 132420220
      // (docs/MAINNET-CAPPED-MODULE-2026-11-08.md)
      cappedFactory: '0x294E901ecb66af280C1cDD26fD871601d89a2Dca',
      // floor-v1, 2026-11-12, block 133121257; the Safe allowed it on GangHandlerAdmin at block 133123169
      // (docs/MAINNET-FLOOR-MODULE-2026-11-12.md)
      floorFactory: '0x057d2C1557a0E8298a1E00834D6064497f5DC2fC',
      // countdown-v1 (倒计时奖励), 2026-11-17, block 134102359; the Safe allowed it on GangHandlerAdmin (isFactory)
      countdownFactory: '0xa1e3117a59104de7D97667cF22f9AB886a5f2957',
      // the 3.0 tax handler's GangHandlerAdmin: a countdown factory counts only when its admin() is this one (no env
      // override, so an env naming a forged factory can't pass the provenance check)
      handlerAdmin: '0xC833CEC2B283759003945C0Bf8C048aB1949Af76',
      // the pool side of the promoter share, 2026-11-07, block 132218466; the Safe allowed it on GangHandlerAdmin at block
      // 132219892 (docs/MAINNET-GANG-LAUNCHPAD-3-PROMOTE-2026-11-07.md)
      promotePoolFactory: '0xA633e499ADcD69A4F91dc83587096b2c1903167A',
      // GangCallBond (喊单保证金, docs/SPEC-AGENT-CALLS-2026-11-09.md §5), 2026-11-09, block 132609869
      // (docs/MAINNET-CALL-BOND-2026-11-09.md)
      callBond: '0x6d6e4A36e9a231cCc932151cdbFb087Cf3860c3D',
      // claim-burn-v1 (指名悬赏认领), 2026-12-02, block 136983916 (registry 0xb70F…98d5)
      claimFactory: '0x7De1AB4f48EabC76845864011a46d0756753d7AB',
      // GangPreGateVault (玻璃房开闸蓄水池), 2026-12-02, block 136983835
      preGateVault: '0x6756EF4EcC9865e63712CE5b5f4add91c1Ec7386',
    },
    // 2026-10-31, pad block 130874052: 2.0 with the creator fee and the graduation target the creator picks (the create
    // target until 3.0; its tokens trade and claim here); its own GangRouter, GangBond, buy-back factory
    // (buyback-burn-v4), split-v1, lp-burn-v1 and combo-v1 factories, all bound to this pad and listed on its own
    // GangHandlerAdmin
    {
      gen: '2.0', pad: '0x770331a9accdb53ACb4a45B6c5B7D151fADCe557', router: '0xa83209d6bfC2B220cD86410cCDDC71FEb354844a',
      bond: '0x231339463d04A2127E6dD5756756Dd56853AE0D8', splitterFactory: '0x77e499c892e5E6B3eEe1721e6821e9DA1293803C',
      splitFactory: '0xa73dC3d63AAf72E70b1cb012e5f3A541360Bec59', lpFactory: '0x8ac85f150f87B536fb05eA163908b1077D95c0E4',
      comboFactory: '0xcCeA388DbC0Edb206eC25C9715546d57029198Be',
      cappedFactory: null,
    },
    // 2026-10-27, pad block 130104322. router = the GangRouter proxy: BNB buys and every PancakeSwap trade of a graduated
    // token (V3, 打新 and V2 / Soft / U / S alike). GangBond 2026-10-29 with the re-review L-1 fix; it replaces 0xf26F…C817
    // (never used; CLI 0.15.1–0.16.1) (docs/MAINNET-GANG-BOND-2026-10-29.md). Buy-back factory v3 (one chunk per 4 minutes;
    // docs/MAINNET-BUYBACK-SPLITTER-2026-10-28.md; v2 0x9346…8F2f and v1 0x6bcd…8546 are stopped, their clones keep
    // working). Split factory 2026-10-30 (docs/MAINNET-SPLIT-MODULE-2026-10-30.md), LP factory 2026-10-31
    {
      gen: '1.0', pad: '0x15CFD2dc8278Fb87a1783ef42111618E20874365', router: '0xE040445690Aa56C8b68B7f7038C7b2562B5079C4',
      bond: '0xe92dC940CB23Dc328639A7334e69F9CCdf3a14E4', splitterFactory: '0xf1d5CA816d72e6F130f42662d11b238312A7F1Cd',
      splitFactory: '0x27e08271E52B2D129c824CD245e69471a8d3067c', lpFactory: '0xE0436867dAFcf42Ee1418083251a9B8B61F0C248',
      // combo-v1, 2026-10-31 (the Safe allowed it on GangHandlerAdmin at block 130811492)
      comboFactory: '0xd33C38BE3f8472b3013167830F0638C1704e1DBd',
      cappedFactory: null,
    },
    // 2026-11-02, pad block 131081707: 2.0 金库版 (GangVaultLaunchpad; docs/MAINNET-GANG-VAULT-LAUNCHPAD-2026-11-02.md).
    // The 2.0 curves, each bound at create to one vault the platform listed (createWithVault, by the wallet the Safe
    // named for that vault: gang create --vault). Never the create target of a plain create. Its own GangRouter; no
    // GangBond and no module factories (none is wired to it)
    {
      gen: VAULT_GEN, pad: '0xE90851A90C6278E3d6e4C24320101f8B13D90A11', router: '0xAcd4944A4090c13d9DACAe60f3019cef9d9bB1Ad',
      bond: null, splitterFactory: null, splitFactory: null, lpFactory: null, comboFactory: null, cappedFactory: null,
    },
  ],
  testnet: [
    // 2026-11-03, proxy block 140496214: 3.0 (docs/TESTNET-GANG-LAUNCHPAD-3-2026-11-03.md), vault mode since its fourth
    // upgrade, 铸币飞轮 mode and 打新 through the entry since (fly tax handler 0x2d03…231f, vault core 0x570B…6494). Its own
    // GangRouter, tax handler (GangHandlerAdmin 0x0fb8…9D23), GangBond and module factories
    {
      gen: PAD3_GEN, pad: '0x0508232833aE6849c03b28F7aA248BBd5cFCceE2', router: '0x09544Fd87c5Ff2c4fb05885A76861A12e83f87b9',
      bond: '0xa87727dc3CC28a44709649A22aDbD77287B99fc1', splitterFactory: '0x3533E63EF0386adfBC96227C50f1b82EEA18d110',
      splitFactory: '0xf8d4FA57FD65Bf16427Eef653518811fFa2606dc', lpFactory: '0x4A3aC160eAF4A2747046b119631988D5D8056B07',
      comboFactory: '0xdc1687961c8aAf5A0340c1A73b604cf3a2be543C',
      // capped-v1, 2026-11-08 (deployed at block 141527185, allowed on the GangHandlerAdmin at block 141527190)
      cappedFactory: '0xe3f61865d98993dd39c136Af19651C6F6686498A',
      // floor-v1, 2026-11-11 (deployed at block 142099242, allowed on the GangHandlerAdmin at block 142099247;
      // docs/TESTNET-FLOOR-MODULE-2026-11-11.md)
      floorFactory: '0x0804C018201D8fFe378b873b41B67f136dbdc3F8',
      // countdown-v1 (倒计时奖励), 2026-11-17, with maxRound (deployed at block 143183058, allowed on the GangHandlerAdmin at
      // block 143183063; docs/TESTNET-COUNTDOWN-REWARD-2026-11-17.md). The earlier factory 0x2Be9…aCdE (no maxRound) is
      // superseded
      countdownFactory: '0x0f83ABC7d39C0d043d3f5612E304D9395B5fe582',
      handlerAdmin: '0x0fb8280B88a4DF00e8654cfE9cBd544D104a9D23',
      // the pool side of the promoter share, 2026-11-05 (docs/TESTNET-GANG-LAUNCHPAD-3-2026-11-03.md)
      promotePoolFactory: '0x7a68A65d27591a21C44f91015F930422BA79F1c2',
      // GangCallBond, 2026-11-09, block 141708762 (docs/TESTNET-CALL-BOND-2026-11-09.md)
      callBond: '0xBE2B8519278E9D31B6c4040bAd35f727fD5d2A70',
      // claim-burn-v1 (指名悬赏认领), 2026-12-01, block 145931188 (allowed on GangHandlerAdmin; registry 0xDd63…D83a)
      claimFactory: '0xbb4A695F1208aBFeAAeF6670b08d19F945d9884B',
      // GangPreGateVault (玻璃房开闸蓄水池), 2026-12-01, block 145931144
      preGateVault: '0x07Fa95c32fb08a229393229794B4E3e21c547D80',
    },
    // 2026-10-31, pad block 139940227: 2.0 with the graduation target the creator picks (GRAD_BNB_TIERS, createWithGradTarget;
    // docs/SPEC-CURVE-GRAD-TARGET-2026-10-31.md), the create target until 3.0; buy-back factory buyback-burn-v4, split-v1,
    // lp-burn-v1, its own GangBond
    {
      gen: '2.0', pad: '0xb14d415f70D7F99f0D93Bd3BF76e0D6b38b53B3E', router: '0x5a4FA2D91638a305EdF027894753c943f095dDAA',
      bond: '0x39749B59066d9cd1c55E2Fc48B31a3978C9951F9', splitterFactory: '0xDC9EdA9a29F4Ff66E7dAb6E5A2142df5a7aC0f6e',
      splitFactory: '0xb9ab949C717a4F7f05c7B003C612C437280C3513', lpFactory: '0xAEec7e7948FfDb7a212E14c0b9cc1DA2922436E4',
      comboFactory: '0x312c86F7139b3e3a75ee66b4D5Bfdbe5077584BD',
      cappedFactory: null,
    },
    // 2026-10-31, pad block 139866088: the first 2.0 (creator fee, no graduation pick), no longer creating; its tokens trade
    // and claim here. Its modules from the same scripts as 1.0's (docs/TESTNET-GANGLAUNCHPAD2-2026-10-31.md)
    {
      gen: '2.0', pad: '0x6381707406eb7E8EF8EdaF2DedBfFcEFFC0b39be', router: '0xb21828C49A526FA293C48990070a518e9ab9FC08',
      bond: '0x913966122b9f8CC00C0d81000988A483c6B7F97f', splitterFactory: '0xBc26A6585B3Dc2Cbf1522475fB5b18df6C1033AE',
      splitFactory: '0x860D51808E9FBB4f887FC7d0Aa9e1F8E19E00879', lpFactory: '0x4f1544e4e8853fC62088f0A4eCbEF409D2e11619',
      comboFactory: null, // none: its tokens can't have a combined recipient
      cappedFactory: null,
    },
    // set 10 (2026-10-27: §23 aggregator entries). GangBond 2026-10-29, block 139463214 — the audited version (earlier:
    // 0x587f…5d7E, 0x5a99…d716, 0xB034…EBE3; docs/TESTNET-GANG-BOND-2026-10-28.md); split and LP factories
    // docs/TESTNET-SPLIT-MODULE-2026-10-30.md, docs/TESTNET-LP-MODULE-2026-10-30.md
    {
      gen: '1.0', pad: '0xFebF58ba418ab4a3B3f054827eb11E99369C5BB1', router: '0x6bB660f310a9644Dc173E7Cf2F73498716D9C9F6',
      bond: '0xd6a8dd5d1E6641a34A255f25Db2B3ED397CB1086', splitterFactory: '0x7E63fF8A9FB9Ab1BE4e2128e9f6C8D1054292BBe',
      splitFactory: '0x5F7dC7502E945A860Cf49cca72dA8bD60Fb1567E', lpFactory: '0xA729C60FCa0Bd0D28a55E22126D3fE412AA41591',
      comboFactory: '0x52a8f90a92E5C1828b4436a0B99C6b293f7F4CFE',
      cappedFactory: null,
    },
    // 2026-11-01, pad block 140215635: 2.0 金库版, testnet v3 (docs/TESTNET-GANG-VAULT-LAUNCHPAD-2026-11-01.md)
    {
      gen: VAULT_GEN, pad: '0x9108e7b85e69060A5E626A04Ce6DEf323071C8a9', router: '0x9bF3E197a6719Af856a7c82d23CABFdBcc184f69',
      bond: null, splitterFactory: null, splitFactory: null, lpFactory: null, comboFactory: null, cappedFactory: null,
    },
  ],
}
// what a generation brings to a ctx (gen: '1.0' | '2.0' | PAD3_GEN | VAULT_GEN, null for a pad named by the env that this CLI does not know)
const GEN_FIELDS = ['gen', 'pad', 'router', 'bond', 'splitterFactory', 'splitFactory', 'lpFactory', 'comboFactory', 'cappedFactory', 'floorFactory', 'claimFactory', 'preGateVault', 'promotePoolFactory', 'callBond', 'countdownFactory', 'handlerAdmin']
// the env names of each field, per network (new name first; the old per-command names still work as aliases)
const GEN_ENV = {
  mainnet: {
    pad: ['GANG_PAD', 'GANG_V3_PAD', 'GANG_FAIR_PAD'], router: ['GANG_ROUTER'], bond: ['GANG_BOND'],
    splitterFactory: ['GANG_SPLITTER_FACTORY'], splitFactory: ['GANG_SPLIT_FACTORY'], lpFactory: ['GANG_LP_FACTORY'],
    comboFactory: ['GANG_COMBO_FACTORY'], cappedFactory: ['GANG_CAPPED_FACTORY'], floorFactory: ['GANG_FLOOR_FACTORY'], claimFactory: ['GANG_CLAIM_FACTORY'], preGateVault: ['GANG_PREGATE_VAULT'], promotePoolFactory: ['GANG_PROMOTE_POOL_FACTORY'],
    callBond: ['GANG_CALL_BOND'], countdownFactory: ['GANG_COUNTDOWN_FACTORY'],
  },
  testnet: {
    pad: ['GANG_TESTNET_PAD', 'GANG_V3_TESTNET_PAD', 'GANG_FAIR_TESTNET_PAD'], router: ['GANG_TESTNET_ROUTER', 'GANG_ROUTER_TESTNET'],
    bond: ['GANG_TESTNET_BOND'], splitterFactory: ['GANG_TESTNET_SPLITTER_FACTORY'], splitFactory: ['GANG_TESTNET_SPLIT_FACTORY'],
    lpFactory: ['GANG_TESTNET_LP_FACTORY'], comboFactory: ['GANG_TESTNET_COMBO_FACTORY'], cappedFactory: ['GANG_TESTNET_CAPPED_FACTORY'], floorFactory: ['GANG_TESTNET_FLOOR_FACTORY'], claimFactory: ['GANG_TESTNET_CLAIM_FACTORY'], preGateVault: ['GANG_TESTNET_PREGATE_VAULT'],
    promotePoolFactory: ['GANG_TESTNET_PROMOTE_POOL_FACTORY'], callBond: ['GANG_TESTNET_CALL_BOND'],
    countdownFactory: ['GANG_TESTNET_COUNTDOWN_FACTORY'],
  },
}

// Public BSC nodes, tried in this order (2026-10-30: each answered eth_call with revert data, tx and receipt reads).
// Several operators, so one node's rate limit or outage does not stop a preview.
export const MAINNET_RPCS = [
  'https://bsc-dataseed.binance.org', 'https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.defibit.io',
  'https://bsc-dataseed1.ninicoin.io', 'https://bsc-rpc.publicnode.com',
]
// publicnode first: the data-seed nodes keep little state and answer `missing trie node` sooner
export const TESTNET_RPCS = [
  'https://bsc-testnet-rpc.publicnode.com', 'https://bsc-testnet.bnbchain.org',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545', 'https://data-seed-prebsc-2-s1.bnbchain.org:8545',
]

/** An RPC variable's value → its URLs (one, or a comma-separated list), or null when unset / empty. */
export const rpcList = (v) => {
  const urls = (v ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return urls.length ? urls : null
}

// what every node would answer alike: the contract's revert, gas or funds the call lacks. Thrown at once, not retried
const SAME_ON_EVERY_NODE = /execution reverted|gas required exceeds allowance|insufficient funds/i
const sameOnEveryNode = (e) => e?.code === 3 || SAME_ON_EVERY_NODE.test(e?.details ?? '')
// list → the index of the node that answered last; the next call (of any client on that list) starts there
const lastGood = new Map()

/**
 * viem transport over a list of nodes. A call goes to the node that answered last and moves down the list when it
 * fails (rate limit, timeout, the node's own error), so a dead node costs one timeout, not one per call. A revert is the
 * contract's answer and is thrown as it is. One URL: plain http with viem's retries, as before. (viem's fallback()
 * starts every call at the first node, and its ranking keeps a timer that holds the process open.)
 */
export function rpcTransport(urls) {
  if (urls.length === 1) return http(urls[0])
  const key = urls.join(',')
  const nodes = urls.map((u) => http(u, { retryCount: 0, timeout: 8_000 }))
  return ({ chain }) => {
    const live = nodes.map((n) => n({ chain }))
    return createTransport({
      key: 'gang', name: 'Gang RPC', type: 'gang', retryCount: 1,
      async request({ method, params }) {
        const first = lastGood.get(key) ?? 0
        let error
        for (let k = 0; k < live.length; k++) {
          const i = (first + k) % live.length
          try {
            const r = await live[i].request({ method, params })
            lastGood.set(key, i)
            return r
          } catch (e) {
            if (sameOnEveryNode(e)) throw e
            error = e
          }
        }
        throw error
      },
    })
  }
}

const env = (...names) => {
  for (const n of names) if (process.env[n]) return process.env[n]
  return null
}

const sameAddr = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

/**
 * The generations of a network as this run sees them, newest first. The env overrides the create target (the first):
 * a GANG_PAD naming a known pad makes that generation the target, with its own contracts; an unknown pad gets only the
 * router, bond and factories the env names. Every contract the env does not override stays the generation's own, so a
 * pad is never paired with another generation's router or bond: a variable naming another built-in generation's
 * contract (an old GANG_TESTNET_ROUTER set for set 10, say) is left out — that generation's tokens use it anyway.
 */
export function gangGens(testnet) {
  const net = testnet ? 'testnet' : 'mainnet'
  const set = Object.fromEntries(Object.entries(GEN_ENV[net]).map(([k, names]) => [k, env(...names)]))
  const list = GANG_GENS[net]
  const first = { ...(set.pad ? (list.find((g) => sameAddr(g.pad, set.pad)) ?? { gen: null, pad: set.pad }) : list[0]) }
  for (const k of GEN_FIELDS.slice(2)) {
    if (set[k] && !list.some((g) => !sameAddr(g.pad, first.pad) && sameAddr(g[k], set[k]))) first[k] = set[k]
  }
  return [first, ...list.filter((g) => !sameAddr(g.pad, first.pad))].map(genFields)
}

/** The 2.0 金库版 generation of `gens` (a ctx's gens or gangGens(testnet)), or null when the network has none. */
export const vaultGenOf = (gens) => gens.find((g) => g.gen === VAULT_GEN) ?? null

const VAULT_PROBE = encodeFunctionData({ abi: parseAbi(['function vaultOf(address token) view returns (address)']), functionName: 'vaultOf', args: [zeroAddress] })
const vaultModes = new Map()
const NOT_YET_MS = 10 * 60_000
// a call the contract refused (a revert, with or without data), not the node failing; an internal error (-32603) is the node's
const refused = (e) => !e?.walk?.((x) => x?.code === -32603)
  && !!e?.walk?.((x) => x?.code === 3 || x?.name === 'ExecutionRevertedError' || /execution reverted/i.test(x?.details ?? ''))
/**
 * Whether `pad` serves the vault mode (createWithVault, vaultOf, lockedOf, vaultCreator): the 2.0 金库版 pad always,
 * 1.0 and 2.0 never (both known without a call); 3.0 (and a pad named by the env) once an upgrade added it, told by a
 * vaultOf(address(0)) call that succeeds with exactly 32 bytes (before that upgrade 3.0 has no fallback: it reverts
 * without data). A revert is false; any other error (the RPC) is thrown, never taken for "no vault mode".
 */
export async function vaultModeOf(ctx, pad = ctx.pad) {
  const known = [...GANG_GENS.mainnet, ...GANG_GENS.testnet].find((g) => sameAddr(g.pad, pad))
  if (known?.gen === VAULT_GEN) return true
  if (known && known.gen !== PAD3_GEN) return false
  const key = `${ctx.chainId}:${pad.toLowerCase()}`
  const hit = vaultModes.get(key)
  // "served" is kept for the run; "not yet" for NOT_YET_MS only, so a long-lived process (gang mcp) sees the upgrade
  if (!hit || (hit.no && Date.now() - hit.at > NOT_YET_MS)) {
    const entry = { at: Date.now(), no: false }
    entry.p = ctx.client.call({ to: pad, data: VAULT_PROBE }).then((r) => (r?.data?.length ?? 0) === 66).catch((e) => {
      if (refused(e)) return false
      vaultModes.delete(key)
      throw e
    }).then((yes) => { entry.no = !yes; return yes })
    vaultModes.set(key, entry)
    return entry.p
  }
  return hit.p
}

const VAULT_OF_ABI = parseAbi(['function vaultOf(address token) view returns (address)'])
/**
 * The lock vault `token` is bound to on ctx.pad (ctx on the token's generation), or null: none (a pad without the vault
 * mode, or a token created without one). Every 2.0 金库版 token has one. Throws on an RPC error.
 */
export async function tokenVaultOf(ctx, token) {
  if (!(await vaultModeOf(ctx))) return null
  const v = await ctx.read(ctx.pad, VAULT_OF_ABI, 'vaultOf', [token])
  return v === zeroAddress ? null : v
}

/**
 * Why a vault-bound token takes no GangBond: report() slashes as soon as the creator's WALLET balance is below the
 * promised holding, and tokens locked into the vault are not in the wallet, so one lock forfeits the whole bond.
 */
export const VAULT_NO_BOND = 'this token is bound to a lock vault, so it takes no GangBond: a bond is slashed (anyone can report it) as soon as the creator\'s wallet balance drops below the promised holding, and tokens locked into the vault are no longer in the wallet, so a single lock (often made in the vault\'s own app) would forfeit the whole bond'

/** A generation's contracts as ctx fields (missing ones null). */
export const genFields = (g) => Object.fromEntries(GEN_FIELDS.map((k) => [k, g?.[k] ?? null]))

/**
 * Network settings for `gang v3` (kind 'v3') or `gang fair` (kind 'fair'): the same pad on a merged deployment. pad,
 * router, bond and the factories are the create target's; `gens` lists every generation (atTokenPad moves a ctx to the
 * one that has a token).
 */
export function padNets(kind) {
  const alias = kind === 'v3' ? 'V3' : 'FAIR'
  const [main, test] = [gangGens(false), gangGens(true)]
  return {
    mainnet: {
      chainId: '56', chain: bsc, ...genFields(main[0]), gens: main,
      rpcs: rpcList(env('GANG_RPC_URL')) || MAINNET_RPCS,
      wbnb: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', explorer: 'https://bscscan.com',
    },
    testnet: {
      chainId: '97', chain: bscTestnet, ...genFields(test[0]), gens: test,
      rpcs: rpcList(env('GANG_TESTNET_RPC_URL', `GANG_${alias}_TESTNET_RPC_URL`)) || TESTNET_RPCS,
      wbnb: '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd', explorer: 'https://testnet.bscscan.com',
    },
  }
}

export const NOT_ON_MAINNET = 'no gang launchpad address for this network — set GANG_PAD (and GANG_ROUTER for BNB buys / mints and pool trades), or add --testnet to use the BSC testnet deployment'

/**
 * Errors of the merged token (GangToken) and handler (GangTaxHandler) that can surface through a pad call, plus the
 * pad's WrongKind (declared here in case the pad has it: decoding goes by selector, an unused entry costs nothing).
 */
export const MERGED_ERRORS_ABI = parseAbi([
  'error Untaxed()', 'error NotReclaimable()', 'error NotLocked()', 'error WrongKind()', 'error TransfersLocked()',
  'error StillLocked()', 'error SwapBackOutOfGas()', 'error SellDuringFlashSwap()', 'error BadKind()',
  // 2.0, both kinds: the graduation amount / raise in the quote is more than a PancakeSwap pair can hold
  'error QuoteAmountTooLarge()',
  // the token deployer, on a create from a pad it no longer lists (a pad stops creating at a cut-over)
  'error OnlyLaunchpad()',
])
export const MERGED_HINTS = {
  Untaxed: 'this token is untaxed (0% / 0%): it never gets a pool tax, a tax route or dividends; nothing to release or claim on it',
  NotReclaimable: 'only a 打新 (fair-mint) token can be sold back to the pad; a V3 token is sold on its curve (gang sell)',
  NotLocked: 'the sale already launched (the token is unlocked): sell-back is over, trade the token on PancakeSwap',
  WrongKind: 'this token is the other kind on the merged pad: V3 tokens use `gang v3 …`, 打新 tokens use `gang fair …`',
  BadKind: 'the tax handler refused the token kind (a pad / handler wiring problem): report it to gang',
  TransfersLocked: 'the token is locked until graduation / launch: before that it moves only through the pad',
  StillLocked: 'the token has not graduated / launched yet',
  SwapBackOutOfGas: 'too little gas for the sell-time tax chunk: re-run with the estimated gas limit (do not cap it lower)',
  SellDuringFlashSwap: 'a sell paid in from a flash swap callback is refused by this token',
  OnlyLaunchpad: 'on a create: this pad has stopped creating tokens (its token deployer no longer lists it); its existing tokens keep working. Leave GANG_PAD / GANG_TESTNET_PAD and their aliases unset to create on the current pad, or update the CLI (npm i -g @gangfun/cli@latest)',
  QuoteAmountTooLarge: 'in this quote the graduation target / raise is more than a PancakeSwap pair can hold (the quote is priced far below BNB, often by a skewed --ref-pool): pick another quote or reference pool',
}

const KIND_ABI = parseAbi(['function kindOf(address token) view returns (uint8)'])
const KINDS = ['none', 'v3', 'fair', 'fly', 'gangswap']
/** kindOf of a GangSwap curve token (gangswap.js): its own kind, never 'v3'. */
export const GANGSWAP_KIND = KINDS.indexOf('gangswap')
/** The kinds that trade on a V3 bonding curve. */
export const isCurveKind = (kind) => kind === 'v3' || kind === 'gangswap'
/** Why a module, bond or reward does not apply to a GangSwap token, as the fields of fail(); `what`: 'a GangBond', … */
export const gangSwapTakesNone = (kind, what) => (kind === 'gangswap' ? `this is a GangSwap token (it graduates into GangSwap, not PancakeSwap): it takes no ${what}` : null)

/** 'v3' | 'fair' | 'fly' | 'gangswap' | 'none' from the merged pad's kindOf (fly and gangswap: 3.0 only); null on a pad without kindOf (before the merge) or on an RPC error. */
export async function kindOf(ctx, token) {
  try {
    return KINDS[Number(await ctx.read(ctx.pad, KIND_ABI, 'kindOf', [token]))] ?? null
  } catch {
    return null
  }
}

/**
 * Which generation's pad has `token`, asked of every pad of ctx.gens at once: { g, kind } with kind 'v3' | 'fair' |
 * 'gangswap' (3.0's GangSwap curves) | 'fly' (3.0's own 铸币飞轮 tokens; V1 / V2 ones are on GangFlywheelPad, not in ctx.gens: fly.js finds those);
 * { g: null, kind: 'none' } when no pad has it; kind null when a pad could not be read and no other one has it.
 */
export async function genOf(ctx, token) {
  const gens = ctx.gens ?? [ctx]
  const kinds = await Promise.all(gens.map((g) => kindOf({ ...ctx, pad: g.pad }, token)))
  const i = kinds.findIndex((k) => k !== null && k !== 'none')
  if (i >= 0) return { g: gens[i], kind: kinds[i] }
  return { g: null, kind: kinds.includes(null) ? null : 'none' }
}

/**
 * Move ctx to the generation whose pad has `token`: its pad, router, GangBond and factories. ctx stays on the create
 * target when no pad has the token (the caller then says what it is not). → the token's kind as genOf gives it (null:
 * a pad could not be read, see KIND_UNREAD); undefined when `token` is not an address (the caller refuses it).
 */
export async function atTokenPad(ctx, token) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(token ?? '')) return undefined
  const { g, kind } = await genOf(ctx, token)
  if (g && !sameAddr(g.pad, ctx.pad)) {
    Object.assign(ctx, genFields(g))
    delete ctx._tax // the tax handler and the fee constants are the pad's
    delete ctx.fees
  }
  return kind
}

/**
 * Point ctx at the generation whose pad is `pad` (a module's own pad()), as atTokenPad does for a token; false when `pad`
 * is none of this network's GangLaunchpad pads.
 */
export function atPad(ctx, pad, testnet) {
  const g = gangGens(testnet).find((x) => sameAddr(x.pad, pad))
  if (!g) return false
  if (!sameAddr(g.pad, ctx.pad)) {
    Object.assign(ctx, genFields(g))
    delete ctx._tax
    delete ctx.fees
  }
  return true
}

const LISTING_ABI = parseAbi([
  'function taxHandler() view returns (address)',
  'function owner() view returns (address)',
  'function moduleOf(address module) view returns (address)',
])
/**
 * The factory that listed `module` on ctx.pad's tax handler (GangHandlerAdmin, the handler's owner: moduleOf), or null
 * when it never listed it: not one of the platform's modules, whatever its moduleType() says.
 */
export async function listedBy(ctx, module) {
  const handler = await ctx.read(ctx.pad, LISTING_ABI, 'taxHandler')
  const admin = await ctx.read(handler, LISTING_ABI, 'owner')
  const factory = await ctx.read(admin, LISTING_ABI, 'moduleOf', [module])
  return /^0x0{40}$/.test(factory) ? null : factory
}

/** What a command says when atTokenPad could not read every pad (null): retry rather than a wrong "not this kind". */
export const KIND_UNREAD = { error: 'could not read which GangLaunchpad has this token (kindOf; RPC error)', retry: 'same command again' }

/** The 2.0 creator fee: 70% of the 1% curve fee of each V3 curve trade, kept on the pad for the token's creator. */
export const CREATOR_FEE_ABI = parseAbi([
  'function CREATOR_FEE_SHARE_BPS() view returns (uint256)',
  'function creatorFeeOf(address token) view returns (uint256)',
  'function claimCreatorFee(address token, address to) returns (uint256 amount)',
  'error NotCreator()',
  'event CreatorFeeAccrued(address indexed token, address indexed creator, uint256 amount)',
  'event CreatorFeeClaimed(address indexed token, address indexed creator, address indexed to, uint256 amount)',
])
const feeShares = new Map()
// a call that hit a contract without the function: no return data, or a revert without data. An RPC's internal error
// (-32603) also comes back from viem as a revert, so it is told apart by its code
const noSuchFunction = (e) => !e?.walk?.((x) => x?.code === -32603)
  && !!e?.walk?.((x) => x?.name === 'ContractFunctionZeroDataError' || (x?.name === 'ContractFunctionRevertedError' && !x.data && (!x.raw || x.raw === '0x')))
/**
 * The pad's creator share of the curve fee in bps (7000 on 2.0); null on a 1.0 pad. A built-in generation is known
 * without a call (1.0: null); a pad named by the env is asked: a 1.0 pad has no CREATOR_FEE_SHARE_BPS (the call reverts
 * without data). Any other error (the RPC) is thrown, so a 2.0 token is never shown as 1.0.
 */
export async function creatorFeeShareOf(ctx, pad = ctx.pad) {
  const known = [...GANG_GENS.mainnet, ...GANG_GENS.testnet].find((g) => sameAddr(g.pad, pad))
  if (known?.gen === '1.0') return null
  const key = `${ctx.chainId}:${pad.toLowerCase()}`
  if (!feeShares.has(key)) {
    const p = ctx.read(pad, CREATOR_FEE_ABI, 'CREATOR_FEE_SHARE_BPS').then(Number).catch((e) => {
      if (!known && noSuchFunction(e)) return null
      feeShares.delete(key)
      throw e
    })
    feeShares.set(key, p)
  }
  return feeShares.get(key)
}

/**
 * The V3 curve graduation target (GangLaunchpad 2.0): the creator picks one of GRAD_BNB_TIERS (BNB raised) with
 * createWithGradTarget, create takes TARGET_GRAD_BNB (9 on 2.0). 1.0 has neither pick nor tiers: every curve 15 BNB.
 */
export const GRAD_TARGET_ABI = parseAbi([
  'function GRAD_BNB_TIERS() pure returns (uint256[4])',
  'function TARGET_GRAD_BNB() view returns (uint256)',
  'function gradTargetOf(address token) view returns (uint256)',
  'function graduationAmountFor(address quote, address refPool, uint256 gradBnb) view returns (uint256)',
  'error BadGradTarget()',
  'event GradTargetSet(address indexed token, uint256 gradBnb)',
])
const gradTiers = new Map()
const bnbNum = (wei) => Number(wei / 10n ** 15n) / 1000
/**
 * The graduation targets a creator may pick on `pad`, in BNB ([6, 9, 12, 15]); null on a pad without the pick (1.0,
 * known without a call, or an older 2.0 build: GRAD_BNB_TIERS reverts without data). An RPC error is thrown.
 */
export async function gradTiersOf(ctx, pad = ctx.pad) {
  const known = [...GANG_GENS.mainnet, ...GANG_GENS.testnet].find((g) => sameAddr(g.pad, pad))
  if (known?.gen === '1.0') return null
  const key = `${ctx.chainId}:${pad.toLowerCase()}`
  if (!gradTiers.has(key)) {
    const p = ctx.read(pad, GRAD_TARGET_ABI, 'GRAD_BNB_TIERS').then((t) => t.map(bnbNum)).catch((e) => {
      if (noSuchFunction(e)) return null
      gradTiers.delete(key)
      throw e
    })
    gradTiers.set(key, p)
  }
  return gradTiers.get(key)
}
/** A token's graduation target in BNB raised: its pick (gradTargetOf) where the pad has one, else the pad's TARGET_GRAD_BNB. */
export async function gradTargetBnbOf(ctx, token) {
  if (await gradTiersOf(ctx)) {
    const v = await ctx.read(ctx.pad, GRAD_TARGET_ABI, 'gradTargetOf', [token])
    if (v > 0n) return bnbNum(v)
  }
  return bnbNum(await ctx.read(ctx.pad, GRAD_TARGET_ABI, 'TARGET_GRAD_BNB'))
}

/**
 * Why `token` is not a `want` ('v3' | 'fair') token on this pad, as { error, hint, kind } for fail(): points at the right
 * subcommand when kindOf says it is the other kind. `net` is appended to the suggested command (' --testnet' or '').
 */
export async function notThisKind(ctx, token, want, net = '') {
  const kind = await kindOf(ctx, token)
  const ask = want === 'v3' ? 'a LaunchpadV3 (tax) token' : 'a 打新 (fair-mint) sale'
  if (kind === 'fly') {
    return { error: `this is a 铸币飞轮 (Mint Flywheel) token: gang info / buy / sell / mint / withdraw --token ${token}${net} pick the right pad code`, kind }
  }
  if (kind === 'gangswap') {
    return { error: `this is a GangSwap curve token${want === 'fair' ? ', not a 打新 sale' : ''}: gang info / status / buy / sell --token ${token}${net} pick the right code`, kind }
  }
  if (kind === 'fair' && want === 'v3') {
    return { error: `this is a 打新 (fair-mint) token, not a V3 token: gang info / buy / sell / mint / withdraw --token ${token}${net} pick the right pad code`, kind }
  }
  if (kind === 'v3' && want === 'fair') {
    return { error: `this is a V3 (bonding-curve) token, not a 打新 sale: gang info / buy / sell --token ${token}${net} pick the right pad code`, kind }
  }
  return { error: `not ${ask} on this pad`, kind }
}
