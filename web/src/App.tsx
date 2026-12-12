import { useEffect, useMemo, useRef, useState } from "react";
import {
  useAccount,
  useConnect,
  useDisconnect,
  usePublicClient,
  useReadContract,
  useSwitchChain,
  useWaitForTransactionReceipt,
  useWriteContract,
} from "wagmi";
import { formatEther, keccak256, parseAbiItem, parseEther, stringToHex } from "viem";
import { FLAG_DEFS, NETWORKS, TIER_NAMES, type NetworkKey } from "./config";
import { AGENT_ID_ABI, REGISTRY_ABI } from "./abi";

// ── helpers ────────────────────────────────────────────────────────────────
const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const fmtDate = (ts?: bigint) =>
  !ts || ts === 0n ? "—" : new Date(Number(ts) * 1000).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
/** Agent ID tokenId derivation, proven on-chain: uint256(keccak256(name)). */
const tokenIdOf = (name: string) => BigInt(keccak256(stringToHex(name.trim().toLowerCase())));

const TOKEN_URI_ABI = [
  { type: "function", name: "tokenURI", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "string" }] },
] as const;

/** SPACE ID metadata URL looks like …/metadata/<name>.json — recover the display name. */
const nameFromTokenUri = (uri?: string | null): string | null => {
  if (!uri) return null;
  const m = uri.match(/\/metadata\/([^/]+)\.json/i);
  return m ? `${decodeURIComponent(m[1])}.ai` : null;
};

const POLICY_SET_EVENT = parseAbiItem(
  "event PolicySet(address indexed user, uint256 indexed agentTokenId, uint8 flags, uint256 maxTxValueWei)",
);

type Policy = {
  agentTokenId: bigint;
  flags: number;
  maxTxValueWei: bigint;
  registeredAt: bigint;
  lastCheckInAt: bigint;
  currentStreak: number;
  bestStreak: number;
  totalCheckIns: number;
  exists: boolean;
};

function usePolicy(net: (typeof NETWORKS)[NetworkKey], address?: `0x${string}`) {
  const q = useReadContract({
    address: net.registry ?? undefined,
    abi: REGISTRY_ABI,
    functionName: "getPolicy",
    args: address ? [address] : undefined,
    chainId: net.chain.id,
    query: { enabled: !!net.registry && !!address },
  });
  const policy = (q.data as Policy | undefined) ?? undefined;
  return { ...q, policy };
}

function TxPreview(props: {
  net: (typeof NETWORKS)[NetworkKey];
  fnLabel: string;
  extra?: [string, string][];
}) {
  const { net } = props;
  return (
    <div className="preview">
      <strong>Pratinjau transaksi — baca sebelum menandatangani</strong>
      <table>
        <tbody>
          <tr><td>Jaringan</td><td>{net.label} (chainId {net.chain.id})</td></tr>
          <tr><td>Kontrak tujuan</td><td><span className="addr">{net.registry}</span></td></tr>
          <tr><td>Fungsi</td><td>{props.fnLabel}</td></tr>
          <tr><td>Nilai terkirim</td><td>0 BNB — transaksi ini tidak memindahkan dana</td></tr>
          <tr><td>Approval token</td><td>Tidak ada — situs ini tidak pernah meminta approve</td></tr>
          {props.extra?.map(([k, v]) => (
            <tr key={k}><td>{k}</td><td>{v}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PolicyForm(props: {
  net: (typeof NETWORKS)[NetworkKey];
  tokenId: bigint;
  initialFlags?: number;
  initialMaxTx?: string;
  submitLabel: string;
  onDone: () => void;
}) {
  const { net, tokenId } = props;
  const [selected, setSelected] = useState<Record<number, boolean>>(() => {
    const init: Record<number, boolean> = {};
    for (const f of FLAG_DEFS) init[f.bit] = ((props.initialFlags ?? 7) & f.bit) !== 0;
    return init;
  });
  const [maxTx, setMaxTx] = useState(props.initialMaxTx ?? "");
  const [reviewed, setReviewed] = useState(false);
  const { writeContract, data: hash, isPending, error } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash });

  const flags = FLAG_DEFS.reduce((acc, f) => acc + (selected[f.bit] ? f.bit : 0), 0);
  let maxWei = 0n;
  let maxValid = true;
  try {
    maxWei = maxTx.trim() === "" ? 0n : parseEther(maxTx.trim() as `${number}`);
  } catch {
    maxValid = false;
  }

  useEffect(() => {
    if (receipt.isSuccess) props.onDone();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.isSuccess]);

  return (
    <div>
      {FLAG_DEFS.map((f) => (
        <label className="check" key={f.bit}>
          <input
            type="checkbox"
            checked={!!selected[f.bit]}
            onChange={(e) => setSelected((s) => ({ ...s, [f.bit]: e.target.checked }))}
          />
          <span><strong>{f.title}</strong><br /><span className="muted small">{f.desc}</span></span>
        </label>
      ))}
      <p className="small muted" style={{ marginBottom: 4 }}>Batas nilai transaksi tanpa konfirmasi ekstra (BNB, opsional — kosongkan untuk 0):</p>
      <input type="text" inputMode="decimal" placeholder="cth. 0.1" value={maxTx} onChange={(e) => setMaxTx(e.target.value)} />
      {!maxValid && <p className="bad small">Format angka tidak valid.</p>}
      <TxPreview
        net={net}
        fnLabel="Daftarkan / perbarui kebijakan keamanan saya (setPolicy)"
        extra={[
          ["Agent ID tokenId", tokenId.toString()],
          ["Aturan aktif", `${flags} dari 7 (bitmask)`],
          ["Batas nilai", maxWei === 0n ? "0 / tidak diatur" : `${formatEther(maxWei)} BNB`],
        ]}
      />
      <label className="check">
        <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
        <span>Saya sudah membaca pratinjau di atas dan paham transaksi ini hanya mencatat kebijakan saya — tanpa memindahkan dana dan tanpa approval apa pun.</span>
      </label>
      <button
        className="primary"
        disabled={!reviewed || !maxValid || isPending || receipt.isLoading}
        onClick={() =>
          writeContract({
            address: net.registry!,
            abi: REGISTRY_ABI,
            functionName: "setPolicy",
            args: [flags, maxWei, tokenId],
            chainId: net.chain.id,
          })
        }
      >
        {isPending ? "Menunggu tanda tangan di wallet…" : receipt.isLoading ? "Menunggu konfirmasi jaringan…" : props.submitLabel}
      </button>
      {receipt.isSuccess && <p className="ok">Berhasil tercatat on-chain. Tx: <span className="addr">{hash}</span></p>}
      {error && <p className="bad small">Transaksi gagal/dibatalkan: {error.message.slice(0, 180)}</p>}
    </div>
  );
}

// Agent path card: Agentic Wallet holders cannot connect that wallet to a
// third-party dApp browser (D0-2 finding) — their agent calls the two
// registry functions directly. This card gives them a copy-paste prompt.
function AgentPathCard(props: { net: (typeof NETWORKS)[NetworkKey] }) {
  const { net } = props;
  const [copied, setCopied] = useState(false);
  if (!net.registry) return null;
  const prompt = `Register my Agent ID on AgentShield, then check in:
1) My Agent ID tokenId = uint256(keccak256("<MY_NAME>")), where <MY_NAME> is my Agent ID name without the .ai suffix.
${net.agentIdIsMock ? `2) On BSC Testnet (chainId 97), if I do not hold a Mock Agent ID yet, first call mint(<MY_ADDRESS>, <TOKEN_ID>) on the MockAgentID contract ${net.agentId}.
3) Then call setPolicy(7, 100000000000000000, <TOKEN_ID>) on the AgentShieldRegistry contract ${net.registry}.` : `2) On BNB Chain (chainId 56), call setPolicy(7, 100000000000000000, <TOKEN_ID>) on the AgentShieldRegistry contract ${net.registry}.`}
${net.agentIdIsMock ? "4" : "3"}) Then call checkIn() on the same registry contract.
Rules: the registry calls are value-0 and need no token approvals. Show me a preview of each transaction and wait for my confirmation in the Binance app before signing anything.`;
  return (
    <div className="card">
      <h2>Punya Agentic Wallet? Daftar lewat agenmu</h2>
      <p className="muted">
        Agentic Wallet memang tidak bisa dihubungkan ke browser dApp pihak ketiga — di dalam aplikasi Binance,
        browser dApp hanya menyambungkan <strong>Web3 Wallet</strong> kamu, bukan Agentic Wallet (terverifikasi
        pada uji D0-2 kami). Karena itu AgentShield menyediakan jalur agen: agenmu memanggil dua fungsi registry
        yang sederhana langsung ke kontrak, dan setiap transaksi tetap kamu konfirmasi sendiri di aplikasi Binance.
        Salin prompt ini ke agenmu (Binance AI Pro, atau agen berkemampuan Binance Agentic Wallet lainnya):
      </p>
      <pre>{prompt}</pre>
      <button
        onClick={() => {
          navigator.clipboard?.writeText(prompt).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        }}
      >
        {copied ? "Tersalin ✓" : "Salin prompt agen"}
      </button>
      <p className="small muted" style={{ marginBottom: 0 }}>
        Ganti &lt;MY_NAME&gt; dengan nama Agent ID-mu{net.agentIdIsMock ? " dan <MY_ADDRESS> dengan alamat wallet-mu" : ""}.
        Angka 7 pada setPolicy berarti ketiga aturan keamanan aktif; batas nilai contoh 0,1 BNB — sesuaikan dengan
        kebijakanmu. Check-in bisa diulang maksimal 1× per 20 jam untuk menjaga streak.
      </p>
    </div>
  );
}

// ── Shield Board ───────────────────────────────────────────────────────────
// Public board of everyone who registered a policy. Registrants are found by
// scanning PolicySet events from the registry's deploy block; all displayed
// data is read back from the contract. This is a board of *registrants'* own
// public declarations — not a name→wallet lookup (which the rules forbid and
// this site deliberately does not offer).
type BoardRow = {
  user: `0x${string}`;
  name: string | null;
  score: number;
  tier: number;
  streak: number;
  checkIns: number;
  active: boolean;
  lastCheckInAt: bigint;
};

function BoardPage(props: { net: (typeof NETWORKS)[NetworkKey] }) {
  const { net } = props;
  const client = usePublicClient({ chainId: net.chain.id });
  const [rows, setRows] = useState<BoardRow[] | null>(null);
  const [err, setErr] = useState("");
  const [scanNote, setScanNote] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!net.registry || !client) return;
      try {
        const latest = await client.getBlockNumber();
        // v2: v1 caches may hold an empty user list from when the public RPC
        // silently returned zero historical logs; never resume from those.
        const cacheKey = `board:v2:${net.registry}`;
        // Known registrants, verified on-chain (isRegistered) 12 Dec 2026.
        // Free BSC RPCs no longer serve historical eth_getLogs reliably
        // (publicnode returns empty success for old ranges), so the board
        // seeds from this list and only scans recent blocks for newcomers.
        // Every row's score/streak is still read live from the contract.
        const SEED: Record<string, string[]> = {
          mainnet: [
            "0x8C9d96418f458Ed1B58FC186c58223BBC766E4a5", // monkeyy.ai
            "0x93fabef80e9b4083935d4ae7bb8fa3a51ef33cd8", // doninfd
            "0xF1A3D84BFB36D8fe3F3C6460147161133Cc6cD62", // giuseppino
            "0xbf95BB6Cf94D7CAc51de6C5F14E6fE30D5aa7910", // getgua
            "0x0ddc5cfbc1473e86c6342964146e1de7cfe0972e", // zeex.ai
            "0x5813d7d0bd1f16aea5c98491cc9d33a9915a7b1f", // irwan13.ai
            "0x2d8b67e85c48a7db98059ce1daa255a298773ba1", // saihabi.ai
            "0x34a56a171bd49a9219bfa3125f696054c949828f", // canskuy.ai
            "0x1288fe2042a0d7095ee5825264840c79dab78f04", // shado.ai
          ],
        };
        const users: string[] = [...(SEED[net.key] ?? [])];
        const seen = new Set(users.map((u) => u.toLowerCase()));
        // Scan only recent blocks for newcomers (seed covers history), or
        // resume from the cache point when it is newer than the window.
        let from = latest > 400000n ? latest - 400000n : net.deployBlock;
        if (from < net.deployBlock) from = net.deployBlock;
        try {
          const c = JSON.parse(localStorage.getItem(cacheKey) || "null") as { to: string; users: string[] } | null;
          if (c) {
            for (const u of c.users) if (!seen.has(u.toLowerCase())) { seen.add(u.toLowerCase()); users.push(u); }
            if (BigInt(c.to) >= from && BigInt(c.to) < latest) from = BigInt(c.to) + 1n;
          }
        } catch { /* fresh scan */ }
        // Chunked parallel scan; a chunk that errors (range cap / rate
        // limit) is split in half and retried. Scan failure must never
        // blank the board — seed/cache rows still render.
        const fetchChunk = async (a: bigint, b: bigint): Promise<void> => {
          if (cancelled || a > b) return;
          try {
            const logs = await client.getLogs({ address: net.registry!, event: POLICY_SET_EVENT, fromBlock: a, toBlock: b });
            for (const l of logs) {
              const u = (l.args as { user?: string }).user;
              if (u && !seen.has(u.toLowerCase())) { seen.add(u.toLowerCase()); users.push(u); }
            }
          } catch (e) {
            if (b - a < 1000n) throw e;
            const mid = (a + b) / 2n;
            await fetchChunk(a, mid);
            await fetchChunk(mid + 1n, b);
          }
        };
        try {
          const CHUNK = 5000n;
          const chunks: Array<[bigint, bigint]> = [];
          for (let a = from; a <= latest; a += CHUNK) chunks.push([a, a + CHUNK - 1n > latest ? latest : a + CHUNK - 1n]);
          let doneChunks = 0;
          for (let i = 0; i < chunks.length; i += 4) {
            if (cancelled) return;
            await Promise.all(chunks.slice(i, i + 4).map(([a, b]) => fetchChunk(a, b)));
            doneChunks += Math.min(4, chunks.length - i);
            setScanNote(`Memindai event pendaftaran… ${doneChunks} / ${chunks.length} bagian`);
          }
          if (cancelled) return;
          // Never cache an empty result — it would poison later visits.
          if (users.length > 0) {
            try { localStorage.setItem(cacheKey, JSON.stringify({ to: latest.toString(), users })); } catch { /* ignore */ }
          }
        } catch { /* scan failed; render seed/cache rows anyway */ }
        const details = await Promise.all(
          users.slice(-200).map(async (u) => {
            const user = u as `0x${string}`;
            const [policy, score, tier, active] = await Promise.all([
              client.readContract({ address: net.registry!, abi: REGISTRY_ABI, functionName: "getPolicy", args: [user] }) as Promise<Policy>,
              client.readContract({ address: net.registry!, abi: REGISTRY_ABI, functionName: "shieldScore", args: [user] }) as Promise<bigint>,
              client.readContract({ address: net.registry!, abi: REGISTRY_ABI, functionName: "badgeTier", args: [user] }) as Promise<number>,
              client.readContract({ address: net.registry!, abi: REGISTRY_ABI, functionName: "isActive", args: [user] }) as Promise<boolean>,
            ]);
            let name: string | null = null;
            try {
              const uri = await client.readContract({ address: net.agentId, abi: TOKEN_URI_ABI, functionName: "tokenURI", args: [policy.agentTokenId] });
              name = nameFromTokenUri(uri as string);
            } catch { /* mock / no metadata — address fallback */ }
            return { user, name, score: Number(score), tier: Number(tier), streak: policy.currentStreak, checkIns: policy.totalCheckIns, active, lastCheckInAt: policy.lastCheckInAt } as BoardRow;
          }),
        );
        if (!cancelled) { setRows(details.sort((a, b) => b.score - a.score)); setScanNote(""); }
      } catch (e) {
        if (!cancelled) setErr(e instanceof Error ? e.message.slice(0, 160) : "Gagal memuat papan.");
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [net.key]);

  if (!net.registry) return <div className="card"><h2>Shield Board</h2><p className="muted">Registry belum deploy di jaringan ini.</p></div>;
  const count = rows?.length ?? 0;
  return (
    <>
      <section className="hero">
        <h1>Shield Board</h1>
        <p>Papan publik para pemilik Agent ID yang sudah mendaftarkan kebijakan keamanannya di AgentShield — semua data dibaca langsung dari kontrak di {net.label}.</p>
      </section>
      {net.key === "mainnet" && rows && (
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <strong>Agent ID terdaftar di mainnet: {count} / 30</strong>
            <span className="muted small">periode submit hackathon selesai 9 Des 2026 — papan tetap live</span>
          </div>
          <div className="progress"><div style={{ width: `${Math.min(100, (count / 30) * 100)}%` }} /></div>
        </div>
      )}
      <div className="card">
        {err && <p className="bad">Gagal memuat papan: {err}</p>}
        {!rows && !err && <p className="muted">{scanNote || "Memuat papan…"}</p>}
        {rows && rows.length === 0 && <p className="muted">Belum ada pendaftar di jaringan ini.</p>}
        {rows && rows.length > 0 && (
          <table className="board">
            <thead>
              <tr><th>#</th><th>Agent ID</th><th>Shield Score</th><th>Badge</th><th>Streak</th><th>Check-in</th><th>Status</th></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.user}>
                  <td>{i + 1}</td>
                  <td>
                    {r.name ? <strong>{r.name}</strong> : <span className="addr">{short(r.user)}</span>}
                    <br /><span className="addr muted">{short(r.user)}</span>
                  </td>
                  <td><strong>{r.score}</strong></td>
                  <td><span className="badge">{TIER_NAMES[r.tier] ?? "Member"}</span></td>
                  <td>{r.streak} hari</td>
                  <td>{r.checkIns}× · terakhir {fmtDate(r.lastCheckInAt)}</td>
                  <td>{r.active ? <span className="ok">Aktif ✓</span> : <span className="muted">Tidak aktif</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

// ── Score card (shareable PNG) ─────────────────────────────────────────────
function ScoreCard(props: {
  net: (typeof NETWORKS)[NetworkKey];
  policy: Policy;
  score?: bigint;
  tier?: number;
  active?: boolean;
}) {
  const { net, policy } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [manualName, setManualName] = useState("");
  const uri = useReadContract({
    address: net.agentId, abi: TOKEN_URI_ABI, functionName: "tokenURI",
    args: [policy.agentTokenId], chainId: net.chain.id,
  });
  const autoName = nameFromTokenUri(uri.data as string | undefined);
  const name = manualName.trim() ? `${manualName.trim().replace(/\.ai$/i, "")}.ai` : autoName ?? "agent";
  const score = props.score !== undefined ? Number(props.score) : null;
  const tierName = TIER_NAMES[props.tier ?? 1] ?? "Member";

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || score === null) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const W = 1200, H = 630;
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, "#0b0e14"); g.addColorStop(1, "#1a2033");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#f0b90b"; ctx.lineWidth = 4;
    ctx.strokeRect(26, 26, W - 52, H - 52);
    ctx.fillStyle = "#f0b90b"; ctx.font = "800 40px 'Segoe UI', sans-serif";
    ctx.fillText("AGENTSHIELD", 70, 105);
    ctx.fillStyle = "#97a1b6"; ctx.font = "600 25px 'Segoe UI', sans-serif";
    ctx.fillText("SHIELD SCORE CARD — BNB CHAIN", 70, 148);
    ctx.fillStyle = "#e8ecf4"; ctx.font = "800 66px 'Segoe UI', sans-serif";
    ctx.fillText(name.length > 26 ? name.slice(0, 25) + "…" : name, 70, 245);
    ctx.fillStyle = "#97a1b6"; ctx.font = "600 27px 'Segoe UI', sans-serif";
    ctx.fillText("SHIELD SCORE", 70, 330);
    ctx.fillStyle = "#f0b90b"; ctx.font = "800 190px 'Segoe UI', sans-serif";
    ctx.fillText(String(score), 66, 505);
    ctx.fillStyle = "#97a1b6"; ctx.font = "700 44px 'Segoe UI', sans-serif";
    ctx.fillText("/ 100", 66 + ctx.measureText(String(score)).width + 155, 505);
    ctx.fillStyle = "#e8ecf4"; ctx.font = "700 34px 'Segoe UI', sans-serif";
    const facts = `Badge ${tierName}  ·  Streak ${policy.currentStreak} hari  ·  ${policy.totalCheckIns} check-in  ·  ${props.active ? "Aktif" : "Tidak aktif"}`;
    ctx.fillText(facts, 70, 572);
    ctx.fillStyle = "#97a1b6"; ctx.font = "24px 'Segoe UI', sans-serif";
    ctx.fillText("agentshield-three-blush.vercel.app — kebijakan keamanan agent, tercatat on-chain", 700, 105);
  }, [name, score, tierName, policy.currentStreak, policy.totalCheckIns, props.active]);

  const shareText = `My agent's Shield Score is ${score ?? "…"} 🛡️ — its safety policy is registered on-chain on AgentShield, the security registry for Agent ID holders. Streak ${policy.currentStreak} days and counting.\n\nRegister your Agent ID: https://agentshield-three-blush.vercel.app\n#BinanceWalletHackathon #AgenticWallet`;

  return (
    <div className="card">
      <h2>Kartu skor — bagikan pencapaian agent-mu</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        Nama pada kartu diambil otomatis dari metadata Agent ID-mu{autoName ? <> (<strong>{autoName}</strong>)</> : ""}. Bila kosong/salah, isi manual:
      </p>
      <input type="text" placeholder="cth. monkeyy" value={manualName} onChange={(e) => setManualName(e.target.value)} style={{ maxWidth: 280, marginBottom: 12 }} />
      <canvas ref={canvasRef} width={1200} height={630} className="scorecard" />
      <div className="row" style={{ marginTop: 12 }}>
        <button
          className="primary"
          onClick={() => {
            canvasRef.current?.toBlob((b) => {
              if (!b) return;
              const a = document.createElement("a");
              a.href = URL.createObjectURL(b);
              a.download = `agentshield-score-${name.replace(".ai", "")}.png`;
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 4000);
            });
          }}
        >
          Unduh PNG
        </button>
        <button onClick={() => window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}`, "_blank", "noreferrer")}>
          Bagikan ke X
        </button>
      </div>
    </div>
  );
}

// ── pages ──────────────────────────────────────────────────────────────────
function PartnersCard() {
  return (
    <div className="card">
      <h2>Partner ekosistem</h2>
      <p className="muted">
        Proyek sesama peserta Binance Agent ID Hackathon yang pemegangnya saling mendaftar lintas
        registri — setiap kemitraan di sini dapat diverifikasi on-chain dari kedua arah.
      </p>
      <p style={{ marginBottom: 4 }}>
        <strong>SYMPHONY</strong> — <a href="https://symphony-opus.pages.dev" target="_blank" rel="noreferrer">symphony-opus.pages.dev</a>
      </p>
      <p className="muted" style={{ marginTop: 0 }}>
        Registry Prelude untuk pemegang Agent ID (registrasi gratis, kursi soulbound). monkeyy.ai —
        pendaftar pertama AgentShield — memegang kursi Prelude di SYMPHONY, dan pemegang Agent ID
        dari kedua proyek diundang saling mendaftar: kebijakan keamanan di AgentShield, kursi
        Prelude di SYMPHONY.
      </p>
    </div>
  );
}

function HomePage(props: { net: (typeof NETWORKS)[NetworkKey]; goDashboard: () => void }) {
  const { net } = props;
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors } = useConnect();
  const { switchChain } = useSwitchChain();
  const [name, setName] = useState("");
  const tokenId = useMemo(() => (name.trim() ? tokenIdOf(name) : 0n), [name]);

  const statsReg = useReadContract({
    address: net.registry ?? undefined, abi: REGISTRY_ABI, functionName: "totalRegistered",
    chainId: net.chain.id, query: { enabled: !!net.registry },
  });
  const statsCi = useReadContract({
    address: net.registry ?? undefined, abi: REGISTRY_ABI, functionName: "totalCheckIns",
    chainId: net.chain.id, query: { enabled: !!net.registry },
  });
  const balance = useReadContract({
    address: net.agentId, abi: AGENT_ID_ABI, functionName: "balanceOf",
    args: address ? [address] : undefined, chainId: net.chain.id,
    query: { enabled: !!address },
  });
  const { policy, refetch: refetchPolicy } = usePolicy(net, address);
  const mint = useWriteContract();
  const mintReceipt = useWaitForTransactionReceipt({ hash: mint.data });
  useEffect(() => {
    if (mintReceipt.isSuccess) balance.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mintReceipt.isSuccess]);

  const wrongChain = isConnected && chainId !== net.chain.id;
  const hasAgentId = (balance.data as bigint | undefined) !== undefined && (balance.data as bigint) > 0n;

  return (
    <>
      <section className="hero">
        <h1>Kebijakan keamanan agent-mu, tercatat on-chain dan terikat pada Agent ID-mu.</h1>
        <p>
          AgentShield adalah registri publik untuk pemilik Agent ID di BNB Chain: daftarkan aturan keamanan
          agent-mu, buktikan agent-mu aktif lewat check-in berkala, dan bangun Shield Score yang bisa dibaca
          dApp mana pun sebelum berinteraksi dengan agent-mu.
        </p>
      </section>

      <div className="stats">
        <div className="stat"><div className="num">{net.registry ? String(statsReg.data ?? "…") : "—"}</div><div className="muted">Agent terdaftar</div></div>
        <div className="stat"><div className="num">{net.registry ? String(statsCi.data ?? "…") : "—"}</div><div className="muted">Total check-in</div></div>
        <div className="stat"><div className="num">0</div><div className="muted">Dana user yang dipegang kontrak ini — memang dirancang begitu</div></div>
      </div>

      {!net.registry && (
        <div className="card"><h2>Mainnet belum rilis</h2>
          <p className="muted">Registry AgentShield di BNB Chain mainnet dijadwalkan deploy 29 November 2026. Untuk sekarang, gunakan mode <strong>BSC Testnet</strong> di atas — semua fitur sudah live di sana dengan Mock Agent ID.</p>
        </div>
      )}

      {net.registry && (
        <div className="card">
          <h2>Daftarkan Agent ID-mu</h2>
          {!isConnected && (
            <>
              <p className="muted">Hubungkan wallet yang memegang Agent ID-mu — di browser biasa gunakan wallet injected (MetaMask/Rabby/dll) atau WalletConnect. Catatan: browser dApp di aplikasi Binance hanya menyambungkan <strong>Web3 Wallet</strong>, bukan Agentic Wallet; holder Agentic Wallet memakai <strong>jalur agen</strong> pada kartu di bawah. Situs ini <strong>tidak</strong> menyediakan login QR / kode pairing Agentic Wallet.</p>
              <div className="row">
                {connectors.map((c) => (
                  <button key={c.uid} className="primary" onClick={() => connect({ connector: c, chainId: net.chain.id })}>
                    Hubungkan — {c.name}
                  </button>
                ))}
              </div>
            </>
          )}
          {isConnected && wrongChain && (
            <>
              <p className="warn">Wallet-mu terhubung ke jaringan lain (chainId {chainId}). Pindah ke {net.label} untuk melanjutkan.</p>
              <button className="primary" onClick={() => switchChain({ chainId: net.chain.id })}>Pindah ke {net.label}</button>
            </>
          )}
          {isConnected && !wrongChain && (
            <>
              <p className="small muted">Wallet: <span className="addr">{address}</span> · Kepemilikan Agent ID di jaringan ini:{" "}
                {balance.isLoading ? "memeriksa…" : hasAgentId ? <span className="ok">terdeteksi ✓</span> : <span className="bad">tidak terdeteksi</span>}
              </p>
              <p className="small" style={{ marginBottom: 4 }}>Nama Agent ID-mu (tanpa akhiran .ai) — tokenId diturunkan dari nama ini dan diverifikasi on-chain:</p>
              <input type="text" placeholder={net.agentIdIsMock ? "cth. namatesting" : "cth. monkeyy"} value={name} onChange={(e) => setName(e.target.value)} />
              {name.trim() && <p className="small muted">tokenId: <span className="addr">{tokenId.toString()}</span></p>}

              {!hasAgentId && net.agentIdIsMock && (
                <div className="preview">
                  <strong>Khusus testnet:</strong> wallet-mu belum punya Mock Agent ID. Mint satu untuk nama di atas
                  (gratis, hanya di testnet — nama bersifat siapa cepat dia dapat di kontrak mock).
                  <div style={{ marginTop: 10 }}>
                    <button disabled={!name.trim() || mint.isPending || mintReceipt.isLoading}
                      onClick={() => mint.writeContract({ address: net.agentId, abi: AGENT_ID_ABI, functionName: "mint", args: [address!, tokenId], chainId: net.chain.id })}>
                      {mint.isPending ? "Menunggu tanda tangan…" : "Mint Mock Agent ID (testnet)"}
                    </button>
                    {mintReceipt.isSuccess && <span className="ok"> — berhasil, kepemilikan sedang diperbarui…</span>}
                    {mint.error && <p className="bad small">{mint.error.message.slice(0, 160)}</p>}
                  </div>
                </div>
              )}
              {!hasAgentId && !net.agentIdIsMock && (
                <p className="bad">Wallet ini tidak memegang Agent ID di BNB Chain, jadi belum bisa mendaftar lewat browser. Bila kamu membuka halaman ini dari aplikasi Binance, alamat yang tersambung ini adalah <strong>Web3 Wallet</strong>-mu — Agentic Wallet (pemegang Agent ID) tidak terekspos ke browser dApp. Gunakan <strong>jalur agen</strong> pada kartu di bawah untuk mendaftar dengan Agentic Wallet-mu. Agent ID sendiri hanya bisa diklaim di dalam aplikasi Binance (Wallet → banner Agent ID).</p>
              )}
              {hasAgentId && policy?.exists && (
                <p className="ok">Wallet ini sudah terdaftar ✓ — ubah kebijakan atau check-in dari halaman Dashboard.</p>
              )}
              {hasAgentId && !policy?.exists && name.trim() && (
                <PolicyForm net={net} tokenId={tokenId} submitLabel="Tandatangani & daftarkan kebijakan saya"
                  onDone={() => { refetchPolicy(); statsReg.refetch(); props.goDashboard(); }} />
              )}
              {hasAgentId && !policy?.exists && !name.trim() && (
                <p className="muted small">Isi nama Agent ID-mu dulu untuk membuka formulir kebijakan.</p>
              )}
            </>
          )}
        </div>
      )}

      {net.registry && <AgentPathCard net={net} />}

      <div className="grid2">
        <div className="card">
          <h3>Cara kerja</h3>
          <p className="muted">1. Daftarkan kebijakan — kontrak memverifikasi kamu pemilik Agent ID tersebut.<br />
          2. Check-in berkala (maksimal 1× per 20 jam) membuktikan agent-mu aktif dan masih dalam kendalimu; streak yang terjaga menaikkan tier badge-mu.<br />
          3. dApp lain membaca kebijakan, status aktif, dan Shield Score-mu langsung dari kontrak sebelum berinteraksi dengan agent-mu.</p>
        </div>
        <div className="card">
          <h3>Keamanan by design</h3>
          <p className="muted">Kontrak registry <strong>tidak menampung dana</strong> dan tidak punya fungsi transfer/withdraw. Situs ini tidak pernah meminta approval token, tidak mengumpulkan seed phrase / private key / kode pairing, dan setiap transaksi selalu kamu konfirmasi sendiri di wallet-mu. Izin owner kontrak hanya satu: menjeda pendaftaran baru — diungkap terbuka di halaman Developer.</p>
        </div>
      </div>

      {net.registry && <PartnersCard />}
    </>
  );
}

function DashboardPage(props: { net: (typeof NETWORKS)[NetworkKey]; goHome: () => void }) {
  const { net } = props;
  const { address, isConnected } = useAccount();
  const { policy, refetch } = usePolicy(net, address);
  const score = useReadContract({
    address: net.registry ?? undefined, abi: REGISTRY_ABI, functionName: "shieldScore",
    args: address ? [address] : undefined, chainId: net.chain.id,
    query: { enabled: !!net.registry && !!address },
  });
  const tier = useReadContract({
    address: net.registry ?? undefined, abi: REGISTRY_ABI, functionName: "badgeTier",
    args: address ? [address] : undefined, chainId: net.chain.id,
    query: { enabled: !!net.registry && !!address },
  });
  const active = useReadContract({
    address: net.registry ?? undefined, abi: REGISTRY_ABI, functionName: "isActive",
    args: address ? [address] : undefined, chainId: net.chain.id,
    query: { enabled: !!net.registry && !!address },
  });
  const ci = useWriteContract();
  const ciReceipt = useWaitForTransactionReceipt({ hash: ci.data });
  const [ciReviewed, setCiReviewed] = useState(false);
  useEffect(() => {
    if (ciReceipt.isSuccess) { refetch(); score.refetch(); tier.refetch(); active.refetch(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ciReceipt.isSuccess]);

  if (!net.registry) return <div className="card"><h2>Mainnet belum rilis</h2><p className="muted">Gunakan mode BSC Testnet untuk melihat dashboard.</p></div>;
  if (!isConnected) return <div className="card"><h2>Hubungkan wallet dulu</h2><p className="muted">Dashboard menampilkan kebijakan untuk wallet yang terhubung. Kembali ke Beranda untuk menghubungkan wallet-mu.</p><button onClick={props.goHome}>Ke Beranda</button></div>;
  if (!policy) return <div className="card"><p className="muted">Memuat kebijakan…</p></div>;
  if (!policy.exists) return <div className="card"><h2>Belum terdaftar</h2><p className="muted">Wallet ini belum mendaftarkan kebijakan di AgentShield.</p><button className="primary" onClick={props.goHome}>Daftar di Beranda</button></div>;

  const nextCheckIn = policy.lastCheckInAt === 0n ? 0n : policy.lastCheckInAt + 20n * 3600n;
  const canCheckIn = nextCheckIn === 0n || BigInt(Math.floor(Date.now() / 1000)) >= nextCheckIn;

  return (
    <>
      <div className="grid2">
        <div className="card" style={{ textAlign: "center" }}>
          <div className="muted">Shield Score</div>
          <div className="score">{String(score.data ?? "…")}</div>
          <div className="muted">dari 100</div>
          <p style={{ marginBottom: 0 }}>
            <span className="badge">Badge: {TIER_NAMES[Number(tier.data ?? 0)]}</span>{" "}
            <span className="badge">{active.data ? "Aktif ✓" : "Tidak aktif"}</span>
          </p>
        </div>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Statistik agent saya</h3>
          <table>
            <tbody>
              <tr><td className="muted">Streak saat ini</td><td><strong>{policy.currentStreak} hari</strong></td></tr>
              <tr><td className="muted">Streak terbaik</td><td>{policy.bestStreak} hari</td></tr>
              <tr><td className="muted">Total check-in</td><td>{policy.totalCheckIns}</td></tr>
              <tr><td className="muted">Terdaftar sejak</td><td>{fmtDate(policy.registeredAt)}</td></tr>
              <tr><td className="muted">Check-in terakhir</td><td>{fmtDate(policy.lastCheckInAt)}</td></tr>
              <tr><td className="muted">Check-in berikutnya</td><td>{canCheckIn ? <span className="ok">bisa sekarang</span> : fmtDate(nextCheckIn)}</td></tr>
            </tbody>
          </table>
          <div style={{ marginTop: 14 }}>
            <TxPreview net={net} fnLabel="Catat check-in keaktifan saya (checkIn)" />
            <label className="check">
              <input type="checkbox" checked={ciReviewed} onChange={(e) => setCiReviewed(e.target.checked)} />
              <span>Saya sudah membaca pratinjau di atas.</span>
            </label>
            <button className="primary" disabled={!canCheckIn || !ciReviewed || ci.isPending || ciReceipt.isLoading}
              onClick={() => ci.writeContract({ address: net.registry!, abi: REGISTRY_ABI, functionName: "checkIn", args: [], chainId: net.chain.id })}>
              {ci.isPending ? "Menunggu tanda tangan…" : ciReceipt.isLoading ? "Menunggu konfirmasi…" : canCheckIn ? "Check-in sekarang" : "Belum waktunya check-in"}
            </button>
            {ciReceipt.isSuccess && <p className="ok">Check-in tercatat ✓ Tx: <span className="addr">{ci.data}</span></p>}
            {ci.error && <p className="bad small">{ci.error.message.slice(0, 180)}</p>}
          </div>
        </div>
      </div>

      <ScoreCard net={net} policy={policy} score={score.data as bigint | undefined} tier={Number(tier.data ?? 0)} active={!!active.data} />

      <div className="card">
        <h2>Kebijakan saya</h2>
        <p className="small muted">Agent ID tokenId: <span className="addr">{policy.agentTokenId.toString()}</span></p>
        {FLAG_DEFS.map((f) => (
          <p key={f.bit} style={{ margin: "6px 0" }}>
            {(policy.flags & f.bit) !== 0 ? <span className="ok">✓ Aktif</span> : <span className="bad">✗ Nonaktif</span>} — {f.title}
          </p>
        ))}
        <p className="small muted">Batas nilai tanpa konfirmasi ekstra: {policy.maxTxValueWei === 0n ? "0 / tidak diatur" : `${formatEther(policy.maxTxValueWei)} BNB`}</p>
        <h3>Perbarui kebijakan</h3>
        <PolicyForm
          net={net}
          tokenId={policy.agentTokenId}
          initialFlags={policy.flags}
          initialMaxTx={policy.maxTxValueWei === 0n ? "" : formatEther(policy.maxTxValueWei)}
          submitLabel="Tandatangani & perbarui kebijakan"
          onDone={() => { refetch(); score.refetch(); }}
        />
      </div>
    </>
  );
}

function DevelopersPage(props: { net: (typeof NETWORKS)[NetworkKey] }) {
  const { net } = props;
  const soliditySnippet = `// SPDX-License-Identifier: MIT
interface IAgentShieldRegistry {
    function isRegistered(address user) external view returns (bool);
    function isActive(address user) external view returns (bool);
    function shieldScore(address user) external view returns (uint256);
    function badgeTier(address user) external view returns (uint8);
    // getPolicy(user) returns the full policy struct:
    // agentTokenId, flags, maxTxValueWei, registeredAt, updatedAt,
    // lastCheckInAt, currentStreak, bestStreak, totalCheckIns, exists
}`;
  const tsSnippet = `import { createPublicClient, http } from "viem";
import { bsc } from "viem/chains";

const client = createPublicClient({ chain: bsc, transport: http() });

// Before interacting with an agent, check its safety posture:
const score = await client.readContract({
  address: REGISTRY_ADDRESS,
  abi: registryAbi,
  functionName: "shieldScore",
  args: [agentWalletAddress],
});`;
  return (
    <>
      <div className="card">
        <h2>Untuk developer</h2>
        <p className="muted">dApp mana pun bisa membaca postur keamanan sebuah agent sebelum berinteraksi dengannya — cukup dengan alamat wallet agent tersebut (bukan pencarian nama; AgentShield memang tidak menyediakan direktori nama→wallet).</p>
        <h3>Alamat kontrak — {net.label}</h3>
        <p className="small">Registry: {net.registry ? <a href={`${net.explorer}/address/${net.registry}`} target="_blank" rel="noreferrer"><span className="addr">{net.registry}</span></a> : <em>belum deploy di mainnet</em>}</p>
        <p className="small">Agent ID ({net.agentIdIsMock ? "mock, khusus testnet" : "SPACE ID Agent ID"}): <a href={`${net.explorer}/address/${net.agentId}`} target="_blank" rel="noreferrer"><span className="addr">{net.agentId}</span></a></p>
        <h3>Antarmuka baca (Solidity)</h3>
        <pre>{soliditySnippet}</pre>
        <h3>Contoh (TypeScript / viem)</h3>
        <pre>{tsSnippet}</pre>
      </div>
      <div className="card">
        <h2>Jalur agen (Agentic Wallet)</h2>
        <p className="muted">
          Holder Agent ID memegang ID-nya di Agentic Wallet, yang tidak terekspos ke browser dApp pihak ketiga
          (browser dApp Binance hanya menyuntikkan Web3 Wallet — temuan uji D0-2 kami, 21 Nov 2026). Karena itu
          interaksi utama AgentShield dirancang ramah-agen: agen user memanggil dua fungsi tulis registry secara
          langsung, dan user mengonfirmasi setiap transaksi di aplikasi Binance seperti biasa.
        </p>
        <pre>{`// Fungsi tulis (keduanya value-0, tanpa approval token):
function setPolicy(uint8 flags, uint256 maxTxValueWei, uint256 agentTokenId)
function checkIn()

// tokenId diturunkan dari nama Agent ID dan diverifikasi on-chain:
//   agentTokenId = uint256(keccak256("<nama tanpa .ai>"))
//   kontrak memeriksa balanceOf(msg.sender) > 0 dan
//   ownerOf(agentTokenId) == msg.sender pada kontrak Agent ID resmi.`}</pre>
        <p className="muted" style={{ marginBottom: 0 }}>
          Prompt siap salin untuk agen tersedia di Beranda pada kartu “Daftar lewat agenmu”.
        </p>
      </div>
      <div className="card">
        <h2>Shield Score & izin owner — diungkap terbuka</h2>
        <p className="muted">
          Skor 0–100 dihitung on-chain: <strong>40</strong> terdaftar · hingga <strong>30</strong> kelengkapan kebijakan
          (10 per aturan aktif) · hingga <strong>30</strong> keaktifan (15 bila check-in ≤7 hari + hingga 15 dari streak
          yang masih hidup, 3 per hari, cap 5 hari). Tier badge diturunkan dari streak: Member (terdaftar),
          Bronze 3, Silver 5, Gold 7 — streak yang mati mengembalikan tier ke Member.
        </p>
        <p className="muted">
          <strong>Izin owner kontrak:</strong> owner hanya dapat menjeda/membatalkan jeda <em>pendaftaran baru</em> dan
          memindahkan kepemilikan kontrak. Owner tidak dapat mengubah kebijakan, streak, atau skor user mana pun,
          dan tidak dapat memindahkan dana — kontrak ini tidak menampung dana sama sekali, tidak memiliki fungsi
          payable/deposit/transfer/withdraw, dan menolak transfer BNB polos.
        </p>
      </div>
    </>
  );
}

// ── root ───────────────────────────────────────────────────────────────────
type Page = "home" | "dashboard" | "board" | "developers";

export default function App() {
  const [page, setPage] = useState<Page>("home");
  // Default to mainnet: the submitted product lives there, and judges/public
  // reviewers landing on the site should see the real board, not the mock.
  const [networkKey, setNetworkKey] = useState<NetworkKey>("mainnet");
  const net = NETWORKS[networkKey];
  const { address, isConnected } = useAccount();
  const { disconnect } = useDisconnect();

  return (
    <div className="wrap">
      <header className="top">
        <div className="logo">Agent<span>Shield</span></div>
        <div className="row">
          <button className={networkKey === "testnet" ? "active" : "ghost"} onClick={() => setNetworkKey("testnet")}>
            BSC Testnet
          </button>
          <button className={networkKey === "mainnet" ? "active" : "ghost"} onClick={() => setNetworkKey("mainnet")}>
            Mainnet
          </button>
          <span className={`badge ${net.key}`}>{net.key === "testnet" ? "MODE TESTNET" : "MAINNET"}</span>
          {isConnected && (
            <button className="ghost" onClick={() => disconnect()}>{short(address)} — Putuskan</button>
          )}
        </div>
      </header>
      <nav className="tabs">
        <button className={page === "home" ? "active" : ""} onClick={() => setPage("home")}>Beranda & Registrasi</button>
        <button className={page === "dashboard" ? "active" : ""} onClick={() => setPage("dashboard")}>Dashboard Saya</button>
        <button className={page === "board" ? "active" : ""} onClick={() => setPage("board")}>Shield Board</button>
        <button className={page === "developers" ? "active" : ""} onClick={() => setPage("developers")}>Developer</button>
      </nav>

      {page === "home" && <HomePage net={net} goDashboard={() => setPage("dashboard")} />}
      {page === "dashboard" && <DashboardPage net={net} goHome={() => setPage("home")} />}
      {page === "board" && <BoardPage net={net} />}
      {page === "developers" && <DevelopersPage net={net} />}

      <footer>
        AgentShield — dibangun untuk Agent ID Hackathon (Binance Wallet × BNB Chain). Kode kontrak open-source (MIT).
        Situs ini tidak menjanjikan keuntungan apa pun, tidak mengumpulkan seed phrase / private key / kode pairing,
        dan tidak menyediakan login QR Agentic Wallet. Setiap transaksi selalu kamu konfirmasi sendiri di wallet-mu.
        {net.key === "testnet" && <> Mode testnet memakai Mock Agent ID — bukan Agent ID asli.</>}
      </footer>
    </div>
  );
}
