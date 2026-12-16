# The token

The Imperion token is launched on Pons (Robinhood Chain's launch factory), paired with ETH. A splitter contract passes ETH
to a buy-and-burn pot, with settings fixed when the splitter is deployed. The pot does exactly one thing with its ETH: buy the token and burn it with the
token's own `burn()`, so the total supply falls by what was burned.

Nothing here is a promise about the token's price or a return to holders. Fees buy and burn the token; that is all
the contracts do.

## Contracts

`contracts/src/token`.

- **ImperionSplitter** is the launch's fee recipient (Pons keeps the ETH on the curve or in its fee escrow until released). `sweep` releases
  what is on the curve, claims the escrow and divides; anyone may call it. Shares are immutable. The project wallet can
  hand its share to another address in two steps; nobody can change anything else. A side that refuses its ETH is
  recorded as pending and never holds up the other.
- **ImperionBurnPot** has no owner and no withdrawal. `setToken` runs once, from the setter wallet, and checks every launch
  setting on chain: launched by the expected dev wallet, fees paid to the splitter, the expected fee settings, paired with ETH,
  Pons' own buyback off. `burn` may be called by anyone at most every 30 minutes; one burn spends at most 1% of the market's ETH
  depth (and in the pool, at most a 1% price move), waits while under 0.001 ETH but never more than 24 hours after the
  last burn, and checks that the total supply fell by exactly what it burned. It buys on the launch curve while the
  token trades there and in its Uniswap v4 pool after.

## Deploying (not done; ready)

The splitter's shares are read from the environment at deploy time; no split is written in this repository.

```
cd contracts
PAYEE_BPS=<payee share> POT_BPS=<pot share> ./deploy/token.sh <bot wallet> <payee wallet> <dev wallet> <launch factory>
```

That is a dry run; add `--broadcast` to send. It deploys the pot at the bot wallet's next nonce and the splitter at the
one after, wired to each other, and prints the splitter's address: the fee recipient to give the launch. After the
launch: `./deploy/set-token.sh <bot wallet> <burn pot> <token>`.

## The burn keeper and the burn log

The engine's burn keeper (`engine/src/keepers/burn.ts`, key `IMPERION_BOT_KEY`) checks every minute: it sweeps the
splitter at most every 30 minutes when there is something to divide (and hourly anyway), and burns through the pot
whenever the pot says a burn is ready. Every amount and every timing rule lives in the contracts; the keeper only calls
them.

`GET /api/burns` is the public burn log: every burn (ETH spent, tokens burned, transaction, time), the totals, the
token's total supply, the ETH in the pot, and what the next burn would spend and when (see API.md).
