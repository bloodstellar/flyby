// One count's trip: Stellar, a session, and back, with what must be refused on the way.
// Usage: node trip/trip.mts CONTRACT.wasm CONTRACT.rv32a RESULT.json

import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Account, Address, Contract, Keypair, nativeToScVal, scValToNative, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { clientOptions, deploy, engineAddress, gas, openFlyby, openHub, openRpc, randomSeed, run, toEngine, TOKEN, uploadCode, type Wallet } from "@flyby/sdk";
import { Counter as EngineCounter, FlybyApp, FlybyTick } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Client as StellarCounter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { bundleMessage } from "../flyby/gateway/src/stellar.ts";

const [wasm, rv32a, result] = process.argv.slice(2);
if (!wasm || !rv32a || !result) throw new Error("Usage: node trip/trip.mts CONTRACT.wasm CONTRACT.rv32a RESULT.json");

const flyby = await openFlyby("http://127.0.0.1:8787");
const port = engineAddress(flyby.status.port);
const { network, hub: hubId, operator } = flyby.status;
if (!network.passphrase.startsWith("Test")) throw new Error("This is only for the test network");
const rpc = openRpc(network);
const { sequence: startLedger } = await rpc.getLatestLedger();

const times: Record<string, number> = {};
const step = async <T>(what: string, work: () => Promise<T>) => {
  const start = performance.now();
  const value = await work();
  times[what] = Math.round(performance.now() - start);
  console.log(`${what.padEnd(48)} ${times[what]} ms`);
  return value;
};
const until = async (what: string, met: () => Promise<boolean>, seconds = 120) => {
  for (const end = Date.now() + seconds * 1000; !(await met()); await sleep(50)) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
};

const transactions: { what: string; hash: string; fee: string }[] = [];
const keep = async (what: string, hash: string) => {
  const seen = await rpc.pollTransaction(hash, { attempts: 30 });
  if (seen.status !== "SUCCESS") throw new Error(`${what}: ${seen.status}`);
  transactions.push({ what, hash, fee: String(seen.resultXdr.feeCharged) });
};
const send = async <T>(what: string, tx: { signAndSend(): Promise<{ result: T; sendTransactionResponse?: { hash: string } }> }) => {
  const sent = await tx.signAndSend();
  await keep(what, sent.sendTransactionResponse!.hash);
  return sent.result;
};

const refusals: Record<string, string> = {};
const refused = async (what: string, wanted: string, work: () => Promise<unknown>) => {
  const said = await work().then(
    () => "nothing: it was allowed",
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
  if (!said.includes(wanted)) throw new Error(`${what}: wanted ${wanted}, and got ${said}`);
  refusals[what] = wanted;
  console.log(`  refused: ${what}: ${wanted}`);
};

const user = Keypair.random();
const other = Keypair.random();
const player = flyby.wallet(randomBytes(32));
const stranger = flyby.wallet(randomBytes(32));
await step("Accounts from the faucets", async () => {
  await flyby.faucet(player.account.address, user.publicKey());
  await flyby.faucet(stranger.account.address, other.publicKey());
});

const options = clientOptions(network, user);
const uploaded = await step("The code on Stellar", () => uploadCode(network, user, readFileSync(wasm)));
const onStellar = await step("The contract on Stellar", async () => {
  const made = await StellarCounter.deploy({ hub: hubId, owner: user.publicKey() }, { ...options, wasmHash: uploaded });
  return new StellarCounter({ ...options, contractId: (await send("deploy", made)).options.contractId });
});
const home = onStellar.options.contractId;
const config = { port, home: toEngine(home), tasks: engineAddress(flyby.status.tasks), random: engineAddress(flyby.status.random) };
const { count, record, increment, countEvery, roll, commit, initialize } = EngineCounter.v0_1;
const app = await step("The contract on the session", () =>
  deploy(player, readFileSync(rv32a), 10n * TOKEN, (at) => initialize.invocation(at, gas(), { config })),
);
await send("set_session", await onStellar.set_session({ operator, engine_app: app }));
const total = (await send("increment", await onStellar.increment({ user: user.publicKey() }))).unwrap();
if (total !== 1n) throw new Error(`The count on Stellar is ${total}`);

const here = async (delegation: bigint) => (await count.view({ client: flyby.client, address: app, args: { delegation } })).value;
const there = async () => (await onStellar.count({ user: user.publicKey() })).result.unwrap();
const hub = openHub(network, hubId, user);
const key = new Address(user.publicKey()).toScVal().toXdr();
const away = async () => (await hub.record({ app: home, key })).result;

// Stellar runs the call as if it were sent now. With "enforce" nobody has signed it, and with "record" everyone would.
const tryOnStellar = async (contract: string, method: string, args: xdr.ScVal[], signatures: "enforce" | "record" = "enforce") => {
  const { sequence } = await rpc.getLatestLedger();
  const source = new Account(other.publicKey(), String(BigInt(sequence) << 32n));
  const tx = new TransactionBuilder(source, { fee: "100", networkPassphrase: network.passphrase }).addOperation(new Contract(contract).call(method, ...args)).setTimeout(60).build();
  const tried = await rpc.simulateTransaction(tx, undefined, signatures);
  if ("error" in tried) throw new Error(tried.error);
};
const bytes = (data: Uint8Array) => nativeToScVal(Buffer.from(data), { type: "bytes" });
const state = (n: bigint) => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(n);
  return out;
};

const delegation = await step("Hand the count over", async () => {
  await flyby.hasRoom();
  const id = (await send("delegate", await onStellar.delegate({ user: user.publicKey(), player: player.account.address }))).unwrap();
  await until("the count to arrive", async () => Boolean((await FlybyPort.v0_1.delegation.view({ client: flyby.client, address: port, args: { delegation: id } })).value));
  return id;
});
if ((await here(delegation)) !== 1n) throw new Error("Another count arrived than was sent");

// the bindings name the reasons only for the counter's own methods, but the contract gives the same ones everywhere
const call = (who: Wallet, method: any, args: object) => run(who, method.invocation(app, gas(), args), increment);
await refused("a stranger adds on the session", "NotAllowed", () => call(stranger, increment, { delegation }));
await refused("a stranger commits", "NotAllowed", () => call(stranger, commit, { delegation }));
await refused("a stranger sends the count home", "NotAllowed", () => call(stranger, FlybyApp.v0_1.flybyRelease, { delegation }));
await refused("a stranger brings a count", "NotAllowed", () =>
  call(stranger, FlybyApp.v0_1.flybyReceive, { delegation: 999n, app: config.home, key: new Uint8Array(key), state: new Uint8Array(state(9n)), data: player.account.address }),
);
await refused("the player plays the timer", "NotAllowed", () => call(player, FlybyTick.v0_1.flybyTick, { tag: delegation }));
await refused("a second start", "AlreadyInitialized", () => call(player, initialize, { config }));
await refused("a count that is not here", "NotHere", () => call(player, increment, { delegation: 999n }));
const who = new Address(user.publicKey()).toScVal();
await refused("adding on Stellar while it is away", "Error(Contract, #1)", () => tryOnStellar(home, "increment", [who], "record"));
await refused("a stranger asks for the count on Stellar", "Error(Auth", () => tryOnStellar(home, "request_undelegation", [who]));
await refused("a stranger plays the hub", "Error(Auth", () => tryOnStellar(home, "flyby_undelegate", [bytes(key), bytes(state(9n))]));

await step("100 increments, one after the other", async () => {
  for (let i = 0; i < 100; i++) await call(player, increment, { delegation });
});
await step("20 more by a timer, one every 50 ms", async () => {
  await call(player, countEvery, { delegation, ms: 50n, times: 20n });
  await until("the timer", async () => (await here(delegation)) >= 121n);
});
await step("A roll of the die", async () => {
  await call(player, roll, { delegation, seed: randomSeed() });
  await until("the die", async () => (await here(delegation)) > 121n);
});
const final = await here(delegation);
if (final > 127n) throw new Error(`The die gave ${final - 121n}`);

await step("Commit to Stellar", async () => {
  await call(player, commit, { delegation });
  await until("the commit", async () => (await there()) === final, 180);
});
const held = await away();
if (!held || !Buffer.from(held.state).equals(state(final))) throw new Error("The hub holds another state");
if ((await onStellar.high_score()).result !== final) throw new Error("The high score is another one");
await step("Take the count home", async () => {
  await send("request_undelegation", await onStellar.request_undelegation({ user: user.publicKey() }));
  await until("the count to come home", async () => !(await away()));
});
if ((await there()) !== final) throw new Error("The count changed on its way home");
await refused("adding on the session after that", "NotHere", () => call(player, increment, { delegation }));
if ((await record.view({ client: flyby.client, address: app, args: { delegation } })).value !== null) throw new Error("The session still has the count");
const next = (await send("increment again", await onStellar.increment({ user: user.publicKey() }))).unwrap();
if (next !== final + 1n) throw new Error(`The count at home is ${next}`);

// An honest session cannot send less than it had. So here someone who is an operator of their own signs both a good commit and a bad one.
const signer = Keypair.random();
const bad = (await send("register_operator", await hub.register_operator({ owner: user.publicKey(), signers: [signer.rawPublicKey()], threshold: 1 }))).unwrap();
await send("set_session to another operator", await onStellar.set_session({ operator: bad, engine_app: app }));
const second = (await send("delegate to another operator", await onStellar.delegate({ user: user.publicKey(), player: player.account.address }))).unwrap();
const signed = (number: bigint, n: bigint, release: boolean) => {
  const bundle = { app: home, commits: [{ key, delegation: second, after: number - 1n, number, state: state(n), release }], actions: [] };
  const signature = signer.sign(bundleMessage(hub, bad, bundle));
  return { operator: bad, ...bundle, signatures: [{ signer: 0, signature }] };
};
await send("a good commit of another operator", await hub.commit(signed(1n, next + 1n, false)));
for (const release of [false, true]) {
  await refused(`a commit that takes away${release ? ", as the count goes home" : ""}`, "`flyby_check` did not allow", async () => {
    (await hub.commit(signed(2n, next, release))).result.unwrap();
  });
}
if ((await there()) !== next + 1n) throw new Error("The bad commit changed the count");

const { events } = await rpc.getEvents({ filters: [{ type: "contract", contractIds: [hubId] }], startLedger, limit: 1000 });
const ours = events.filter((e) => e.topic.some((t) => scValToNative(t) === home));
const told = ours.map((e) => ({ name: String(scValToNative(e.topic[0]!)), hash: e.txHash, value: scValToNative(e.value) }));
for (const { name, hash } of told) {
  if (!transactions.some((t) => t.hash === hash)) await keep(`by the session: ${name}`, hash);
}
const plain = (_: string, v: unknown) => {
  if (typeof v === "bigint") return String(v);
  if (v && typeof v === "object" && "type" in v && v.type === "Buffer" && "data" in v) return Buffer.from(v.data as number[]).toString("hex");
  return v;
};
writeFileSync(result, `${JSON.stringify({ hub: hubId, app: home, count: final, code: { wasm: readFileSync(wasm).length, rv32a: readFileSync(rv32a).length }, times, transactions, refusals, events: told }, plain, 2)}\n`);
for (const { what, hash, fee } of transactions) console.log(`${what.padEnd(34)} ${fee.padStart(9)} ${hash}`);
console.log(`The count came home as ${final}. Hub ${hubId}, contract ${home}`);
