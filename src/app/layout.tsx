import type { Metadata } from "next";
import { getEnv } from "@/lib/env";
import "./globals.css";

export function generateMetadata(): Metadata {
  const { appName, instituteName } = getEnv();
  const isGeneric =
    !instituteName ||
    ["campus", "your institute"].includes(instituteName.trim().toLowerCase());
  const description = isGeneric
    ? "Academic notes, PYQs, and study materials for students, backed by Google Drive."
    : `Academic notes, PYQs, and study materials for ${instituteName} students, backed by Google Drive.`;

  return {
    title: appName,
    description,
    openGraph: {
      title: appName,
      description,
      type: "website",
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
