import { Footer } from "@/components/sections/Footer";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      {children}
      <Footer />
    </div>
  );
}
