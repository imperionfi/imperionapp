"use client";
import Link from "next/link";
import { useLive } from "@/components/Live";
import { Empty } from "@/components/PageHead";
import { compact, marketName, num, rate, shortAddr } from "@/lib/format";

/** The live figures above the board: what is lent, how many markets, and the block they were read at. */
export function BoardFigures({ usdgMarkets, liveMarkets }: { usdgMarkets: number; liveMarkets: number }) {
  const { board } = useLive();
  const lent = board.rows.reduce((s, r) => s + BigInt(r.borrowed), 0n);
  const supplied = board.rows.reduce((s, r) => s + BigInt(r.supplied), 0n);
  const has = board.rows.length > 0;
  return (
    <div className="ans four">
      <div><span className="mono">Out on loan</span><div className="v">{has ? `$${compact(lent)}` : "n/a"}</div><p className="s">USDG borrowed across the markets on the board, right now.</p></div>
      <div><span className="mono">Supplied</span><div className="v">{has ? `$${compact(supplied)}` : "n/a"}</div><p className="s">USDG deposited by lenders into the same markets.</p></div>
      <div><span className="mono">On the board</span><div className="v">{has ? board.rows.length : "n/a"}</div><p className="s">{usdgMarkets ? `Of ${num(usdgMarkets)} Morpho markets that lend USDG, ${liveMarkets} have borrowers. These hold at least 1,000 USDG.` : "Live Morpho USDG markets with at least 1,000 USDG supplied."}</p></div>
      <div><span className="mono"><span className="live-dot"></span>Block</span><div className="v">{board.block ? num(board.block) : "n/a"}</div><p className="s">Every row is read at one block, every 15 seconds.</p></div>
    </div>
  );
}

/** The rate board: every live Morpho USDG market, largest first, updated from the engine's stream. */
export function BoardTable() {
  const { board, misses } = useLive();
  if (!board.rows.length) {
    return (
      <Empty label="Rate board" title="The rate board is not answering right now.">
        <p>The rates are read from Morpho on Robinhood Chain by Imperion&apos;s engine. The board returns as soon as the engine does. Nothing is shown in its place.</p>
      </Empty>
    );
  }
  return (
    <div className="tbl-w">
      <table className="tbl" id="board">
        <thead>
          <tr>
            <th>Market</th>
            <th>Borrow now</th>
            <th>6 h average</th>
            <th className="hide-s">Supply now</th>
            <th className="hide-s">Used</th>
            <th>Lent</th>
            <th className="hide-m">Paid, day</th>
            <th className="hide-m">Paid, week</th>
            <th className="hide-m">Paid, month</th>
          </tr>
        </thead>
        <tbody>
          {board.rows.map((r) => (
            <tr key={r.id} className="lk">
              <td className="nm"><Link href={`/markets/${r.id}`}>{marketName(r.collateral.symbol)}</Link><small>{shortAddr(r.id, 8, 6)}</small></td>
              <td className="big">{rate(r.borrowApr)}%</td>
              <td>{r.avgReady ? `${rate(r.avgBorrowApr)}%` : "not ready"}</td>
              <td className="hide-s">{rate(r.supplyApr)}%</td>
              <td className="hide-s">{rate(r.utilization, 1)}%</td>
              <td>{compact(r.borrowed)}</td>
              <td className="hide-m mu">{r.realized.day ? `${rate(r.realized.day)}%` : "n/a"}</td>
              <td className="hide-m mu">{r.realized.week ? `${rate(r.realized.week)}%` : "n/a"}</td>
              <td className="hide-m mu">{r.realized.month ? `${rate(r.realized.month)}%` : "n/a"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="tbl-n">
        Borrow now is the rate at this moment, per annum. The 6 hour average is the growth of Morpho&apos;s borrow index over the last six hours, the rate Imperion prices against. Paid is what borrowers were actually charged over the last day, week and month, from the rate history. n/a means the market has not been lending that long.
        {misses > 2 ? " The engine has not answered for a moment: these are the last figures it gave." : ""}
      </p>
    </div>
  );
}
