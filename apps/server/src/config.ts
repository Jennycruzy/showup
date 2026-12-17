import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default("127.0.0.1"),
  PUBLIC_BASE_URL: z.string().url().default("http://127.0.0.1:8080"),
  CKB_RPC_URL: z.string().url().default("https://testnet.ckbapp.dev/"),
  LSP_RPC_URL: z.string().url().default("http://127.0.0.1:8227"),
  /** The operator access token for the LSP node. */
  LSP_BISCUIT: z.string().min(10),
  FAUCET_KEY_FILE: z.string().min(1),
  /** A file with the network's settings, for a local test network. Without it the settings come from the test network's shipped config. */
  NETWORK_FILE: z.string().optional(),
  /** What the network is called on the wallet's screens. */
  NETWORK_LABEL: z.string().min(1).max(40).default("CKB testnet"),
  FNN_TESTNET_CONFIG: z.string().default("/opt/showup/bin/config/testnet/config.yml"),
  /** Seals deposit secrets in the database. Losing it loses every held secret, so it is backed up privately. */
  ENGINE_SECRET_KEY: z.string().regex(/^[0-9a-f]{64}$/),
  /** Signs release notices. */
  ENGINE_SIGN_KEY: z.string().regex(/^[0-9a-f]{64}$/),
  ADMIN_KEY: z.string().min(16),
  DB_PATH: z.string().default("/opt/showup/data/showup.db"),
  /** How many deposits one receiving wallet of a host takes before the next wallet is used. */
  RECEIVING_WALLET_SIZE: z.coerce.number().int().min(1).max(100).default(8),
  DATA_DIR: z.string().default("/opt/showup/data"),
  /** Protects the saved wallet state of the wallets we run. */
  DATA_PASSWORD: z.string().min(12),
  WEB_DIR: z.string().optional(),
  /** Test coins handed to a new wallet, in CKB. */
  /** How many new wallets one connection may register per hour. */
  REGISTER_WALLETS_PER_IP_HOUR: z.coerce.number().int().positive().default(30),
  /** How many wallets one connection may fund per day. */
  FAUCET_WALLETS_PER_IP_DAY: z.coerce.number().int().positive().default(5),
  /** Turns on the cheat-check test: our own deposits that are released get settled anyway. Off everywhere that matters. */
  ATTACK_TEST: z.enum(["0", "1"]).default("0"),
  /** The key that writes the daily record cells. Without it the record is served but not written to the chain. */
  RECORD_KEY_FILE: z.string().optional(),
  /** The most deposits a scripted (admin) proof run may lock; the host's receiving wallets are made ahead for it. */
  PROOF_MAX_ADMIN: z.coerce.number().int().min(50).max(500).default(50),
  /** Guest wallets of ours that pay the deposits of a /proof run. */
  PROOF_WALLETS: z.coerce.number().int().min(0).max(20).default(5),
  /** Names the proof wallets. A wallet gets slower with every payment it has made, so a new set (any short word) starts them fresh. */
  PROOF_SET: z.string().regex(/^[a-z0-9]{0,8}$/).default(""),
  /** Names the proof guest wallets when they should be made fresh without making new host wallets; defaults to PROOF_SET. */
  PROOF_GUEST_SET: z.string().regex(/^[a-z0-9]{0,8}$/).optional(),
  /** How many receiving wallets the proof host spreads a run over. */
  PROOF_HOST_WALLETS: z.coerce.number().int().min(1).max(60).optional(),
  /** The show-up record: a host counts as established after this many past events, */
  ESTABLISHED_EVENTS: z.coerce.number().int().min(1).max(50).default(3),
  /** each with this many guests who locked a deposit, */
  ESTABLISHED_GUESTS: z.coerce.number().int().min(1).max(500).default(5),
  /** spread over this many days. */
  ESTABLISHED_DAYS: z.coerce.number().min(0).max(90).default(7),
  /** A record passes with stamps from this many different established hosts. */
  RECORD_HOSTS: z.coerce.number().int().min(1).max(10).default(2),
  /** Judge test wallets kept ready. */
  JUDGE_POOL_SIZE: z.coerce.number().int().min(0).max(30).default(10),
  /** Start putting idle wallets to sleep when this many are awake (the network service allows 320). */
  JANITOR_THRESHOLD: z.coerce.number().int().min(10).max(1000).default(260),
  FAUCET_AMOUNT_CKB: z.coerce.number().int().positive().default(600),
});

export type ServerConfig = z.infer<typeof schema>;

export function readConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`the server settings are missing or wrong: ${names}`);
  }
  return parsed.data;
}
