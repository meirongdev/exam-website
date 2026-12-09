"use client";

import { ErrorFallback } from "@/components/ErrorFallback";

export default function AdminErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorFallback error={error} reset={reset} homeHref="/admin" homeLabel="返回题库" />;
}
