# flyby

A library to write contracts for sessions of [Flyby](https://github.com/FlybyNetwork/flyby)
in [Blood](https://github.com/anomalyco/blood), and a counter that uses it.

> [!WARNING]
> An experiment, for test networks only. Blood is pre-alpha, Flyby is an unaudited prototype, and nobody has reviewed the contracts here.

A Flyby app has two contracts, one on Stellar and one on a fast session beside it. Both
of this counter are written in Blood. It is locked on Stellar's test network, changed in
the session, committed to Stellar and released:

| On testnet | Transaction |
| --- | --- |
| Locked with a count of 1 | [5d5583ce](https://stellar.expert/explorer/testnet/tx/5d5583ce14cd9527f7345397f1039faed9a79a059a0616a7860507b596d53171) |
| Committed with 126 | [de94e62d](https://stellar.expert/explorer/testnet/tx/de94e62d8361dc0fcd50b5bfbc776ce2f36f48d99ec352125ef398b263cd788f) |
| Released | [14e8f062](https://stellar.expert/explorer/testnet/tx/14e8f062f217ee42da3705f7a9ff8c5eec6b9ea98f70dcf4858aacbbd3c4e5d9) |

The same trip with Flyby's own counter, on the same machine:

| | Blood | Flyby |
| --- | --- | --- |
| Contract on Stellar | 5,781 bytes | 6,533 bytes |
| Contract on the session | 31,786 bytes | 35,000 bytes |
| Fee to lock | 1,103,985 stroops | 1,106,925 stroops |
| Fee to commit | 41,703 stroops | 53,050 stroops |
| Fee to release | 10,648 stroops | 10,670 stroops |

Both contracts have the functions, the record format and the refusals of Flyby's own
counter, so Flyby's tools use them without a change.

| Folder | What it holds |
| --- | --- |
| `record` | What travels: the bytes of a count, and the rule that it never goes down |
| `stellar` | The contract on Stellar, with the SDK of Blood Stellar |
| `counter` | The contract on the session, and its interface in `interface.json` |
| `session` | What a session contract needs: encoding, storage, and calls to others |
| `runtime`, `tool` | Making a file for the session's engine out of Blood |
| `trip` | The trip, with what must be refused on the way |

Blood has no target for RV32, the machine of the engine. `tool/build.py` takes what
the compiler writes for WebAssembly and lets clang make RV32 code of it.

## Try it

It needs Blood 0.0.28, clang and lld with RV32, Python 3, Node 24, the `contract`
program of [Blood Stellar's SDK](https://github.com/bloodstellar/sdk), and a copy of
Flyby's repository at commit 511afbe with its packages and its engine.

```sh
ln -s PATH/TO/flyby flyby
ln -s flyby/node_modules node_modules
export LIBRARY_PATH=$(sh PATH/TO/sdk/tools/host.sh)
blood test
trip/run.sh one           # both contracts in Blood
trip/run.sh two theirs    # Flyby's own two, to compare
```

`trip/run.sh` starts a session of its own on this machine, with new accounts that the
test network's faucet pays. Its keys stay in `out/trips/NAME`. The result is in
`result.json` there: transactions, fees, events, times and refusals.

## What is missing

- Only what a counter needs is here: one record of a fixed size, two kinds of
  storage, no events of the session contract, and no tokens.
- The description of the session contract is written by hand in `interface.json`.
- Arguments of a session call may have 256 bytes, and answers of others 64.
- The bad commit in the trip comes from an operator that the script registers, as
  an honest session never sends one.
- Nobody has reviewed the contracts. Test network only, and not for real money.

Apache 2.0. Not affiliated with Flyby, Thruput or the Stellar Development Foundation.
