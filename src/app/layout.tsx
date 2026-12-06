import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "KET 练习", template: "%s · KET 练习" },
  description: "KET 在线练习与自动判分",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh-CN" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
