import Link from "next/link";

export default function NotFound() {
  return (
    <main id="main" className="app lost">
      <h1 className="display">No such post</h1>
      <p>This page does not exist, or the market does not lend USDG.</p>
      <Link className="btn" data-tone="solid" href="/"><span>Back to the start</span></Link>
    </main>
  );
}
