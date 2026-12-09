"use client";

import { ErrorFallback } from "@/components/ErrorFallback";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorFallback error={error} reset={reset} homeHref="/" homeLabel="返回首页" />;
}
