"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Link2, Printer } from "lucide-react";
import { Button } from "@/components/ui/Button";

/** Hand the receipt to someone else: as a link, or on paper or PDF. */
export function SlipActions() {
  const [note, setNote] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setNote("Link copied");
    } catch {
      setNote("Could not copy the link");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNote(""), 2000);
  }

  return (
    <div className="no-print flex flex-wrap items-center justify-center gap-2">
      <Button variant="ghost" size="sm" className="text-primary-text!" onClick={copy}>
        {note === "Link copied" ? <Check size={15} aria-hidden /> : <Link2 size={15} aria-hidden />}
        {note || "Copy link"}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="text-primary-text!"
        onClick={() => window.print()}
      >
        <Printer size={15} aria-hidden />
        Print or save as PDF
      </Button>
      <output className="sr-only">{note}</output>
    </div>
  );
}
