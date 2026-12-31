"use client";

import { useEffect, useRef, useState } from "react";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { pharmacyService, type GenericMedication } from "@/lib/services";
import { Loader2, Minus, Plus, Search, ShoppingCart } from "lucide-react";

const SEARCH_LIMIT = 20;
const MAX_QUANTITY = 100_000;

export type GenericStockRequestLineItem = {
  generic: number;
  quantity: number;
  name?: string;
  unit?: string;
};

type Props = {
  items: GenericStockRequestLineItem[];
  onItemsChange: (items: GenericStockRequestLineItem[]) => void;
  addButtonClassName?: string;
  defaultQuantity?: string;
};

export function GenericStockRequestItemsBuilder({
  items,
  onItemsChange,
  addButtonClassName = "bg-teal-600 hover:bg-teal-700",
  defaultQuantity = "1",
}: Props) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const [results, setResults] = useState<GenericMedication[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<GenericMedication | null>(null);
  const [quantity, setQuantity] = useState(defaultQuantity);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      try {
        const response = await pharmacyService.getNursingGenerics({
          search: debouncedSearch.trim(),
          page: 1,
          page_size: SEARCH_LIMIT,
        });
        if (!cancelled) setResults((response.results || []).slice(0, SEARCH_LIMIT));
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch]);

  const resetPicker = () => {
    setSelected(null);
    setSearch("");
    setQuantity(defaultQuantity);
    searchRef.current?.focus();
  };

  const selectGeneric = (generic: GenericMedication) => {
    if (items.some((item) => item.generic === generic.id)) {
      toast.error("This generic name is already on your list.");
      return;
    }
    setSelected(generic);
    setSearch("");
    setQuantity(defaultQuantity);
  };

  const handleAddItem = () => {
    if (!selected) return;
    const qty = Number.parseInt(quantity, 10);
    if (!Number.isFinite(qty) || qty < 1 || qty > MAX_QUANTITY) {
      toast.error(`Enter a quantity from 1 to ${MAX_QUANTITY.toLocaleString()}.`);
      return;
    }
    if (items.some((item) => item.generic === selected.id)) {
      toast.error("This generic name is already on your list.");
      return;
    }
    onItemsChange([
      ...items,
      {
        generic: selected.id,
        quantity: qty,
        name: selected.name,
        unit: selected.unit || "",
      },
    ]);
    resetPicker();
  };

  const updateQty = (genericId: number, next: number) => {
    const qty = Math.max(1, Math.min(MAX_QUANTITY, next));
    onItemsChange(
      items.map((item) =>
        item.generic === genericId ? { ...item, quantity: qty } : item,
      ),
    );
  };

  const term = search.trim();

  const renderGenericResult = (generic: GenericMedication) => {
    const alreadyAdded = items.some((i) => i.generic === generic.id);
    return (
      <button
        key={generic.id}
        type="button"
        disabled={alreadyAdded}
        onClick={() => selectGeneric(generic)}
        className="w-full text-left px-3 py-2 hover:bg-muted text-sm border-b last:border-b-0 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <div className="font-medium">{generic.name}</div>
        <div className="text-xs text-muted-foreground flex flex-wrap gap-x-2">
          {generic.strength && <span>{generic.strength}</span>}
          {generic.dosage_form && <span>{generic.dosage_form}</span>}
          {alreadyAdded && <span>Already on list</span>}
        </div>
      </button>
    );
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border bg-muted/20 p-3">
        <div className="flex items-center gap-2 mb-2">
          <ShoppingCart className="h-4 w-4 text-muted-foreground" />
          <p className="text-sm font-medium">
            {items.length === 0
              ? "Your request list"
              : `Your request (${items.length} item${items.length === 1 ? "" : "s"})`}
          </p>
        </div>
        {items.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">
            Search by generic name below and add each item. The pharmacist will pick the brand and batch when issuing.
          </p>
        ) : (
          <div className="space-y-2">
            {items.map((item) => {
              const unit = (item.unit || "units").trim();
              return (
                <div
                  key={item.generic}
                  className="flex items-center gap-2 rounded-lg border bg-background p-2"
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">
                      {item.name || "Generic medication"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {item.quantity.toLocaleString()} {unit}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="h-7 w-7"
                      onClick={() => updateQty(item.generic, item.quantity - 1)}
                    >
                      <Minus className="h-3 w-3" />
                    </Button>
                    <Input
                      type="number"
                      min={1}
                      max={MAX_QUANTITY}
                      value={item.quantity}
                      onChange={(e) => {
                        const next = Number.parseInt(e.target.value, 10);
                        if (Number.isFinite(next) && next >= 1) {
                          updateQty(item.generic, next);
                        }
                      }}
                      className="w-16 h-8 text-center text-sm px-1 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="h-7 w-7"
                      onClick={() => updateQty(item.generic, item.quantity + 1)}
                    >
                      <Plus className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                      onClick={() =>
                        onItemsChange(items.filter((i) => i.generic !== item.generic))
                      }
                      title="Remove"
                    >
                      ×
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="border rounded-lg p-4 space-y-3">
        <p className="text-sm font-medium">Add a generic name</p>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            ref={searchRef}
            placeholder="Search by generic name, e.g. Paracetamol..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
            onKeyDown={(e) => {
              if (e.key === "Enter" && selected) {
                e.preventDefault();
                handleAddItem();
              }
            }}
          />
          {loading && term && (
            <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
              <Loader2 className="h-3 w-3 animate-spin" /> Searching...
            </p>
          )}
          {!loading && term && !selected && results.length === 0 && (
            <p className="text-xs text-muted-foreground mt-1">
              No generic name matched your search.
            </p>
          )}
          {results.length > 0 && term && !selected && (
            <div className="absolute top-full left-0 right-0 mt-1 border rounded-lg bg-background shadow-lg z-10 max-h-64 overflow-y-auto">
              {results.map(renderGenericResult)}
            </div>
          )}
        </div>

        {!term && !selected && (
          <div className="border rounded-lg overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b bg-muted/40 text-xs text-muted-foreground">
              <span>Generic names</span>
              {loading ? (
                <span className="flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" /> Loading...
                </span>
              ) : results.length > 0 ? (
                <span>{results.length} shown</span>
              ) : null}
            </div>
            {loading ? (
              <div className="p-4 text-center text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin mx-auto mb-1" />
                Loading generic names...
              </div>
            ) : results.length === 0 ? (
              <p className="p-3 text-xs text-muted-foreground">
                No generic names available.
              </p>
            ) : (
              <div className="max-h-64 overflow-y-auto">
                {results.map(renderGenericResult)}
              </div>
            )}
          </div>
        )}

        {selected && (
          <div className="rounded-lg bg-muted/40 border p-3 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-medium">{selected.name}</p>
                <p className="text-xs text-muted-foreground">
                  {[selected.strength, selected.dosage_form].filter(Boolean).join(" · ") || "Generic medication"}
                </p>
              </div>
              <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={resetPicker}>
                Change
              </Button>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-end gap-2">
              <div className="flex-1">
                <Label className="text-xs">
                  Quantity ({(selected.unit || "units").trim() || "units"})
                </Label>
                <Input
                  type="number"
                  min={1}
                  max={MAX_QUANTITY}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="mt-1"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddItem();
                    }
                  }}
                />
              </div>
              <Button
                type="button"
                onClick={handleAddItem}
                className={`w-full sm:w-auto ${addButtonClassName}`}
              >
                <Plus className="h-4 w-4 mr-2" />
                Add to list
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
