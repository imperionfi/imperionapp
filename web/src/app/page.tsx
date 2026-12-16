import { preload } from "react-dom";
import { Figure } from "@/components/Figure";
import { SmoothScroll } from "@/components/SmoothScroll";
import { Features } from "@/components/sections/Features";
import { FinalCta } from "@/components/sections/FinalCta";
import { Footer } from "@/components/sections/Footer";
import { Hero } from "@/components/sections/Hero";
import { Product } from "@/components/sections/Product";
import { Story } from "@/components/sections/Story";
import { getSettings } from "@/lib/settings";

export default async function Page() {
  const { ca } = await getSettings();
  for (const n of ["body", "wingl", "wingr"]) preload(`/figure/${n}.webp`, { as: "image", crossOrigin: "anonymous" });
  return (
    <>
      <SmoothScroll />
      <Figure />
      <main id="main">
        <Hero ca={ca} />
        <Story />
        <Features />
        <Product />
        <FinalCta />
      </main>
      <Footer />
    </>
  );
}
