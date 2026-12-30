# Design note: how the fair rate is worked out

- **Status**: Partly built. The contract stores a reference price with each receipt
  when a feed is set, [described below](#the-reading-the-contract-can-store), and
  `pnpm demo:receipt` works out the fair amount from it
  ([`figures.ts`](../examples/receipt-demo/figures.ts)). The reference price client
  (#907) and the calculation in the engine (#909, #910) are not built. The worked
  example below is not output from the code.
- **Issue**: [#916](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/916)
- **Design reference**: [RFC 0005 §6, the fair rate](rfcs/0005-signed-receipts.md#6-the-fair-rate)

## What the fair rate is

A receipt shows three numbers for one transfer:

- **Promised**: what the receiving anchor said the recipient would get, taken from
  the quote before the money moved.
- **Delivered**: what the anchor says the recipient got, taken from its signed
  status update after the transfer.
- **Fair**: what the recipient would have got at a public reference exchange rate,
  read at the time the transfer completed.

The fair rate is that public reference rate. It is not a price anyone offered. It
is a yardstick: an outside reading that lets someone who was not part of the
transfer see how far the delivered amount sits from the market rate of the day.

## Where the reference rate comes from

The first source is the fiat exchange rate feed of
[Reflector](https://reflector.network/docs), a price oracle on Stellar. Every
reading on a receipt records three things, so anyone can look it up again:

- the **source** (for example, Reflector's fiat feed);
- the **ledger** the price was read at;
- the **time** of that ledger.

Which currencies the feed covers, how many decimals it uses, how long it keeps old
prices, and whether testnet has a fiat feed at all are recorded separately before
any code depends on them (#908).

## The reading the contract can store

`submit` can also read the oracle and keep what it said at submit time (#915).
It is off until the admin calls `set_oracle(Some(address))`, and read back with
`get_reference(id)`. It reads the payout currency from the body's
`amount_out_asset` (`iso4217:XXX`), and stores price, decimals and the oracle's
timestamp. A currency the feed does not list, or a failing oracle, leaves the
receipt stored without a price. This is the rate at submit time, not at the time
of the transfer.

Run on testnet on 2026-12-22 against the Reflector fiat feed
`CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` (base USD, 14
decimals), with made-up receipts:

| Submit                                                                                                                              | Price stored | CPU instructions | Bytes written | Fee       |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------ | ---------------- | ------------- | --------- |
| [BRL](https://stellar.expert/explorer/testnet/tx/9b562c1e3d35b41eb88127a17233dc1bf6910b21699d23c9698c9332de7636e5)                  | yes          | 4,419,542        | 1,080         | 0.566 XLM |
| [NGN, not in the feed](https://stellar.expert/explorer/testnet/tx/c2bc7a165c446766aafe92818d636a5728eeaec1c6879dccfaf719c917eb8139) | no           | 3,761,902        | 764           | 0.380 XLM |

The test contract is `CBG2O77KCX7VH6PA6IF3T7EH6J43K2K4XNZVWRTV77NPXHDXEBOSHWYL`.
The feed listed EUR, GBP, CHF, CAD, MXN, ARS, BRL, THB and XAU, so NGN receipts
get no price there.

The mainnet fiat feed, `CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC`
(also base USD, 14 decimals), does list NGN. Checked on 2026-12-24, its currencies
were EUR, GBP, CAD, BRL, JPY, CNY, MXN, KRW, TRY, ARS, PEN, VES, CLP, CRC, CDF, COP,
HKD, INR, NGN, PHP, RUB, ZAR, XAU and KES. It updates every five minutes, but if it
stops, it goes on answering with its last price: a receipt submitted a week later
still gets one, and only the stored timestamp shows its age.
`contracts/receipts/src/test/reflector.rs` runs `submit` against a saved copy of this
feed.

## How the numbers are worked out

The cost figure follows the method of the World Bank's
[Remittance Prices Worldwide](https://www.worldbank.org/en/topic/financialinclusion/brief/remittance-prices-worldwide),
so a receipt can be compared with the figures regulators and researchers already
use. In that method, the total cost of sending money is the fee plus the exchange
rate margin, both as a share of the amount sent:

- **Fee**: what the sender paid in fees, divided by the amount sent.
- **Exchange rate margin**: how far the rate the recipient got sits below the
  reference rate, divided by the reference rate.
- **Total cost**: fee plus exchange rate margin.

Issue #910 implements this and cites the World Bank's method document next to the
code. If that document defines a step differently from this summary, the document
wins and this note is corrected.

All amounts are decimal strings, as everywhere else in the project. Nothing is
worked out with floating-point numbers.

## A worked example

A business sends 200.00 USDC to a recipient who is paid in Argentine pesos (ARS).

| What                                     | Value                 |
| ---------------------------------------- | --------------------- |
| Amount sent                              | 200.00 USDC           |
| Fee                                      | 3.00 USDC             |
| Converted after the fee                  | 197.00 USDC           |
| Promised in the quote                    | 262,500.00 ARS        |
| Delivered, from the anchor's signed body | 262,010.00 ARS        |
| Rate the recipient got                   | 1 USDC = 1,330.00 ARS |
| Reference rate at completion             | 1 USDC = 1,350.00 ARS |
| Fair amount (197.00 × 1,350.00)          | 265,950.00 ARS        |

From these:

- **Delivered against promised**: 490.00 ARS less than the quote said, about
  0.19% short.
- **Fee**: 3.00 ÷ 200.00 = **1.50%**.
- **Exchange rate margin**: (1,350.00 − 1,330.00) ÷ 1,350.00 = **1.48%**.
- **Total cost**: 1.50% + 1.48% = **2.98%**.

The receipt would show the three amounts (262,500.00, 262,010.00 and
265,950.00 ARS), the 2.98% total cost, and the source, ledger and time of the
1,350.00 reading.

## What the fair rate does not tell you

Read the fair rate as context, not as a verdict.

- **It is not proof of overcharging.** A gap between delivered and fair includes
  the anchor's costs, its risk and the time it takes to settle. The project never
  calls an anchor's price unfair on the oracle reading alone (RFC 0005, D7).
- **An official rate can understate the real one.** For currencies with a
  parallel market, an official mid-market rate can be well below what a recipient
  could get elsewhere. Then a large margin may still be a good deal for the
  recipient. These currencies carry a caveat on the receipt (#913).
- **No reading means no number.** When there is no reference price for a currency
  or network, the receipt says "no reference". It never fills the gap with a guess
  (#912).
- **A reading is a moment.** The price is read at one ledger. Prices move, and a
  transfer that took hours may have been quoted at a different market rate than
  the one at completion. The recorded ledger and time show exactly which moment
  was used.
- **The oracle can be wrong.** A stale or manipulated oracle price gives a wrong
  fair rate. Recording the source and time makes such a reading checkable, which
  is why no decision is ever made on the oracle alone.
- **Delivered is only as strong as its provenance.** The delivered amount comes
  from the receipt. If the receipt is `unsigned` rather than `anchor-signed`, the
  delivered figure is the sender's word, not the anchor's.

## Open issues this note depends on

| Issue | What it settles                                           |
| ----- | --------------------------------------------------------- |
| #907  | Reading a fiat price from Reflector                       |
| #908  | Which feeds exist, their decimals, retention and testnet  |
| #909  | Promised, delivered and fair as one decimal-safe function |
| #910  | Total cost in World Bank terms, with the method cited     |
| #911  | Storing the reading's source, ledger and time             |
| #912  | "No reference" when no price is available                 |
| #913  | The parallel-market caveat per currency                   |
| #914  | Edge-case tests: zero fee, negative margin, missing price |
