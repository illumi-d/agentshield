# AgentShield — Mainnet Deployment Record

Deployed **2026-11-29** (owner-signed via Rabby + Remix; nothing was signed by an agent).

## Result
- **AgentShieldRegistry (BNB Chain mainnet, chain 56):** `0x2617d1ABD0Bf818c3d6B10e83eb2de26Cacb3A46`
- Constructor argument (official SPACE ID Agent ID): `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F`
- Owner: deployer wallet `0xf98e905ecf80f54274c33863fc90cdf7f2ca9201`
- Deploy transaction: `0x85a501a887f38b9f4d28675c016777f96fcc650607dcceb9ad5293729580fcf7` (block 136,391,754, status success, gasUsed 960,482 — receipt re-verified via public RPC)
- Deployed from `deploy/AgentShieldRegistry.flat.sol` (flattened single file), solc **0.8.24**, optimizer **200 runs** — identical settings to `foundry.toml`.
- Deploy gas cost ≈ **0.000048 BNB** (deployer balance 0.000266 → 0.000218 BNB).

## Post-deploy verification (read-only, via public BSC RPC)
- `owner()` = deployer ✓ · `agentId()` = official Agent ID contract ✓ · `totalRegistered()` = 0 at deploy ✓ · code size 4,083 bytes.
- **Sourcify: exact_match** (creation + runtime), verifiedAt 2026-11-29T08:38:12Z — https://sourcify.dev/#/lookup/0x2617d1ABD0Bf818c3d6B10e83eb2de26Cacb3A46
- Explorer: https://bscscan.com/address/0x2617d1ABD0Bf818c3d6B10e83eb2de26Cacb3A46

## Frontend
`web/src/config.ts` mainnet registry set to the address above; production redeployed on Vercel (https://agentshield-three-blush.vercel.app) and the live bundle verified to contain the mainnet address. Mainnet mode is fully unlocked (registration, dashboard, agent-path prompt).
