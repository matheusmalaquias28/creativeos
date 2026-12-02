"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { startSpaceWithoutMaterialAction } from "@/actions/space";

export function StartSpaceWithoutMaterialButton({ demandId }: { demandId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function start() {
    setError(null);
    startTransition(async () => {
      const res = await startSpaceWithoutMaterialAction(demandId);
      if (res.error) {
        setError(res.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <Button type="button" onClick={start} disabled={pending}>
        {pending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
        Criar Space sem material
      </Button>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
