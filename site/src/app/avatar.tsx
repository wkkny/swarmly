"use client";

import Image from "next/image";
import { useState } from "react";

export default function Avatar({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState("");
  if (failed === src) {
    return <span className="avatar-fallback" aria-hidden="true">{Array.from(name)[0]?.toUpperCase() || "?"}</span>;
  }
  return <Image width={36} height={36} unoptimized src={src} alt="" onError={() => setFailed(src)} />;
}
