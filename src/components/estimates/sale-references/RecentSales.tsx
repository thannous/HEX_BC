"use client";

import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";

const size = 3;

export function RecentSales<T>({ rows, children, onPage }: {
  rows: T[]; children: (row: T) => ReactNode; onPage?: () => void;
}) {
  const [page, setPage] = useState(0);
  const count = Math.ceil(rows.length / size);
  const current = Math.min(page, Math.max(0, count - 1));
  const start = current * size;
  function go(next: number) {
    setPage(next);
    onPage?.();
  }
  return <>
    {rows.slice(start, start + size).map(children)}
    {count > 1 && <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
      {current > 0 && <Button variant="ghost" type="button" size="icon-sm" aria-label="Prix précédents" onClick={() => go(current - 1)}>
        <ChevronLeft />
      </Button>}
      <NativeSelect size="sm" wrapperClassName="w-auto" aria-label="Page de références" value={current}
        onChange={event => go(Number(event.target.value))}>
        {Array.from({ length: count }, (_, n) => <option key={n} value={n}>
          {n === 0 && !current ? `Voir plus (${rows.length - size})` :
            `${n * size + 1} – ${Math.min((n + 1) * size, rows.length)} sur ${rows.length}`}
        </option>)}
      </NativeSelect>
      {current < count - 1 && <Button variant="ghost" type="button" size="icon-sm" aria-label="Prix suivants" onClick={() => go(current + 1)}>
        <ChevronRight />
      </Button>}
    </div>}
  </>;
}
