/* eslint-disable @next/next/no-img-element -- authenticated asset route, not optimisable by next/image */
export function assetUrl(rel: string): string {
  return `/api/assets/${rel.split("/").map(encodeURIComponent).join("/")}`;
}

export function AssetImage({ path, alt, className }: { path: string | null; alt: string; className?: string }) {
  if (!path) return <div className={`grid place-items-center bg-slate-100 text-xs text-slate-500 ${className ?? ""}`}>无图片</div>;
  return <img src={assetUrl(path)} alt={alt} className={className} loading="lazy" />;
}
