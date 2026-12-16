import type { Metadata, Viewport } from "next";
import { Inter_Tight } from "next/font/google";
import { Live } from "@/components/Live";
import { Nav } from "@/components/Nav";
import { WalletProvider } from "@/components/Wallet";
import { getBoard, getContracts } from "@/lib/data";
import { SITE } from "@/lib/routes";
import { getSettings } from "@/lib/settings";
import "./globals.css";
import "./app.css";
import "./landing.css";

const grotesk = Inter_Tight({ variable: "--font-grotesk", subsets: ["latin", "latin-ext"] });

const title = `${SITE.name}: fixed rates on Robinhood Chain`;

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: { default: title, template: `%s | ${SITE.name}` },
  description: SITE.description,
  openGraph: { title, description: SITE.description, images: [{ url: "/og.jpg", width: 1200, height: 630 }], type: "website" },
  twitter: { card: "summary_large_image" },
};
export const viewport: Viewport = { themeColor: "#d9d9d8" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [board, contracts, { x, github }] = await Promise.all([getBoard(), getContracts(), getSettings()]);
  return (
    <html lang="en" className={grotesk.variable}>
      <body>
        <a className="skip" href="#main">Skip to content</a>
        <Live initial={board} deployed={contracts.deployed}>
          <WalletProvider>
            <Nav links={{ x, github }} />
            {children}
          </WalletProvider>
        </Live>
      </body>
    </html>
  );
}
