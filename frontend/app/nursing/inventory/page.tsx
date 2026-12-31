"use client";

import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useReloadOnFocus } from '@/hooks/use-reload-on-focus';
import { useNursingPageAuth } from '@/hooks/use-nursing-page-auth';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { formatPackDisplay, resolvePackSize } from '@/lib/pharmacy/dispense-quantity';
import Link from 'next/link';
import { StandardPagination } from '@/components/shared/StandardPagination';
import { DashboardLayout } from '@/components/shared/DashboardLayout';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { MODAL_SIZES, modalNoOverflow } from '@/components/ui/modal-sizes';
import { pharmacyService } from '@/lib/services';
import { PHARMACY_LOCATIONS } from '@/lib/constants/pharmacy-locations';
import {
  Database, Search, Pill, Package, AlertTriangle, Eye,
  Layers, XCircle, TrendingUp, Hash, Clock, Loader2
} from 'lucide-react';
import { toApiDateFromInstant } from '@/lib/dates';
import { MEDICATION_CATEGORIES } from '@/lib/constants/pharmacy';
import { toast } from 'sonner';

interface MedicationBatch {
  id: string;
  batchNumber: string;
  quantity: number;
  expiryDate: string;
  receivedDate: string;
  supplier: string;
  sourceFromCentralStore?: { request_id?: string; issue_id?: string; issued_at?: string; from_location?: string } | null;
}

interface MedicationInventoryItem {
  id: string;
  medicationId?: number;
  name: string;
  genericName: string;
  category: string;
  strength: string;
  dosageForm: string;
  packSize: number;
  manufacturer: string;
  currentStock: number;
  minimumStock: number;
  lastRestocked: string;
  expiryDate: string;
  batches: MedicationBatch[];
  batchCount?: number;
}

const categories = MEDICATION_CATEGORIES;

function transformWardStockItems(results: any[]): MedicationInventoryItem[] {
  return results.map((item: any) => {
    const genericName = (item.generic && item.generic.name) || item.generic_name || '';
    return {
      id: item.id.toString(),
      medicationId: item.id,
      name: item.name || 'Unknown',
      genericName,
      category: item.category || 'All Categories',
      strength: item.strength || '',
      dosageForm: item.form || item.dosage_form || '',
      packSize: resolvePackSize(item),
      manufacturer: item.manufacturer || '',
      currentStock: Number(item.store_quantity ?? 0),
      minimumStock: Number(item.location_min_stock ?? 0),
      lastRestocked: '',
      expiryDate: item.nearest_expiry || '',
      batches: [],
      batchCount: Number(item.batch_count ?? 0),
    };
  });
}

export default function NursingInventoryPage() {
  const { handleAuthError } = useNursingPageAuth();
  const location = PHARMACY_LOCATIONS.WARD_CARE;
  const [inventory, setInventory] = useState<MedicationInventoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);
  const batchesCacheRef = useRef<Record<number, MedicationBatch[]>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebouncedValue(searchQuery, 300);
  const [categoryFilter, setCategoryFilter] = useState('All Categories');
  const [stockFilter, setStockFilter] = useState('all');

  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(50);
  const [totalCount, setTotalCount] = useState(0);

  const [stats, setStats] = useState({
    total: 0,
    outOfStock: 0,
    lowStock: 0,
    totalUnits: 0,
    expiringSoon: 0,
    expired: 0,
  });

  const [showViewModal, setShowViewModal] = useState(false);
  const [showBatchesModal, setShowBatchesModal] = useState(false);
  const [selectedMedication, setSelectedMedication] = useState<MedicationInventoryItem | null>(null);

  const loadWardCareStats = useCallback(async () => {
    try {
      const s = await pharmacyService.getWardStockStats({
        location,
        expiring_within_days: 90,
        search: debouncedSearch.trim() || undefined,
        medication__category: categoryFilter !== 'All Categories' ? categoryFilter : undefined,
        stock_status: stockFilter !== 'all' ? stockFilter : undefined,
      });
      setStats({
        total: s.total ?? 0,
        outOfStock: s.out_of_stock ?? 0,
        lowStock: s.low_stock ?? 0,
        totalUnits: Number(s.total_units ?? 0),
        expiringSoon: s.expiring_soon ?? 0,
        expired: s.expired ?? 0,
      });
    } catch (err) {
      console.error('Error loading ward care inventory stats:', err);
      if (handleAuthError(err)) return;
      toast.error('Failed to load inventory statistics');
    }
  }, [location, debouncedSearch, categoryFilter, stockFilter, handleAuthError]);

  const loadInventory = useCallback(async (opts: { silent?: boolean } = {}) => {
    const requestId = ++requestSeqRef.current;
    const showSpinner = !opts.silent && !hasLoadedRef.current;
    try {
      if (showSpinner) {
        setLoading(true);
        setError(null);
      } else if (!opts.silent) {
        setRefreshing(true);
      }
      const params: any = {
        page: currentPage,
        page_size: itemsPerPage,
        search: debouncedSearch.trim() || undefined,
        location,
      };
      if (categoryFilter !== 'All Categories') params.medication__category = categoryFilter;
      if (stockFilter !== 'all') params.stock_status = stockFilter;
      const response = await pharmacyService.getWardStockSummary(params);
      if (requestId !== requestSeqRef.current) return;
      setTotalCount(response.count || response.results.length);
      setInventory(transformWardStockItems(response.results));
    } catch (err: unknown) {
      if (requestId !== requestSeqRef.current) return;
      if (handleAuthError(err)) return;
      if (!opts.silent) {
        const msg = err instanceof Error ? err.message : 'Failed to load inventory';
        setError(msg);
      }
      console.error('Error loading ward care inventory:', err);
    } finally {
      if (requestId === requestSeqRef.current) {
        hasLoadedRef.current = true;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [currentPage, itemsPerPage, debouncedSearch, categoryFilter, stockFilter, location, handleAuthError]);

  const silentRefresh = useCallback(() => {
    void loadWardCareStats();
    void loadInventory({ silent: true });
  }, [loadWardCareStats, loadInventory]);

  const loadBatchesForMedication = useCallback(async (med: MedicationInventoryItem): Promise<MedicationBatch[]> => {
    if (!med.medicationId) return [];
    const cached = batchesCacheRef.current[med.medicationId];
    if (cached) return cached;
    const res = await pharmacyService.getInventory({
      medication: String(med.medicationId),
      location,
      page_size: 100,
    });
    const batches: MedicationBatch[] = (res.results || []).map((item: any) => ({
      id: String(item.id),
      batchNumber: item.batch_number,
      quantity: Number(item.quantity),
      expiryDate: item.expiry_date,
      receivedDate:
        toApiDateFromInstant(item.source_from_central_store?.issued_at) ||
        toApiDateFromInstant(item.created_at),
      supplier: item.supplier || '',
      sourceFromCentralStore: item.source_from_central_store || null,
    }));
    batchesCacheRef.current[med.medicationId] = batches;
    return batches;
  }, [location]);

  const openWithBatches = useCallback(async (med: MedicationInventoryItem, show: 'view' | 'batches') => {
    setSelectedMedication(med);
    if (show === 'view') setShowViewModal(true);
    else setShowBatchesModal(true);
    try {
      const batches = await loadBatchesForMedication(med);
      const latestReceived = batches
        .map((b) => b.receivedDate)
        .filter(Boolean)
        .sort()
        .pop() || '';
      setSelectedMedication((prev) =>
        prev && prev.id === med.id
          ? { ...prev, batches, lastRestocked: latestReceived || prev.lastRestocked }
          : prev,
      );
    } catch (err) {
      if (handleAuthError(err)) return;
      toast.error('Failed to load ward receipts');
    }
  }, [handleAuthError, loadBatchesForMedication]);

  useEffect(() => {
    void loadWardCareStats();
  }, [loadWardCareStats]);

  useEffect(() => {
    void loadInventory();
  }, [loadInventory]);

  useReloadOnFocus(silentRefresh);

  const getDaysUntilExpiry = (expiryDate: string) => {
    const today = new Date();
    const expiry = new Date(expiryDate);
    return Math.ceil((expiry.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  };

  const getExpiryBadgeColor = (expiryDate: string) => {
    const days = getDaysUntilExpiry(expiryDate);
    if (days < 0) return 'bg-red-500 text-white';
    if (days <= 30) return 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400';
    if (days <= 90) return 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400';
    return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400';
  };

  const getStockStatus = (med: MedicationInventoryItem) => {
    if (med.currentStock === 0) return 'Out of Stock';
    if (med.currentStock <= med.minimumStock) return 'Low Stock';
    return 'In Stock';
  };

  const getStockColor = (status: string) => {
    switch (status) {
      case 'Out of Stock': return 'bg-red-100 text-red-800 border-red-200 dark:bg-red-900/30 dark:text-red-400';
      case 'Low Stock': return 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400';
      case 'In Stock': return 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-400';
      default: return 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-400';
    }
  };

  return (
    <DashboardLayout>
      <div className="container mx-auto p-4 sm:p-6 space-y-4 sm:space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
              <Database className="h-8 w-8 text-teal-500" />
              Ward Stock
            </h1>
                <p className="text-muted-foreground mt-1">Ward Care stock received from Central Store</p>
          </div>
          <div className="flex gap-2">
            <Button asChild variant="outline">
              <Link href="/nursing/inventory/usage">Usage Records</Link>
            </Button>
            <Button asChild className="bg-teal-600 hover:bg-teal-700">
              <Link href="/nursing/requests">Request from Central Store</Link>
            </Button>
          </div>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Total Items</p>
                  <p className="text-2xl sm:text-3xl font-bold text-teal-600">{stats.total}</p>
                </div>
                <Package className="h-6 w-6 text-teal-500" />
              </div>
            </CardContent>
          </Card>
          <Card className={stats.outOfStock > 0 ? 'border-red-200 dark:border-red-800' : ''}>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Out of Stock</p>
                  <p className="text-2xl sm:text-3xl font-bold text-red-600">{stats.outOfStock}</p>
                </div>
                <XCircle className="h-6 w-6 text-red-500" />
              </div>
              {stats.outOfStock > 0 && <p className="text-xs text-red-600 mt-1">Requires attention</p>}
            </CardContent>
          </Card>
          <Card className={stats.lowStock > 0 ? 'border-amber-200 dark:border-amber-800' : ''}>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Low Stock</p>
                  <p className="text-2xl sm:text-3xl font-bold text-amber-600">{stats.lowStock}</p>
                </div>
                <AlertTriangle className="h-6 w-6 text-amber-500" />
              </div>
              {stats.lowStock > 0 && <p className="text-xs text-amber-600 mt-1">Reorder soon</p>}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Total Units</p>
                  <p className="text-2xl sm:text-3xl font-bold text-emerald-600">{stats.totalUnits.toLocaleString()}</p>
                </div>
                <TrendingUp className="h-6 w-6 text-emerald-500" />
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Stock Alerts Banner */}
        {(stats.outOfStock > 0 || stats.lowStock > 0) && (
          <Card className="bg-gradient-to-r from-amber-50 to-red-50 dark:from-amber-900/20 dark:to-red-900/20 border-amber-200 dark:border-amber-800">
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <AlertTriangle className="h-5 w-5 text-amber-600" />
                <div>
                  <p className="font-medium text-amber-800 dark:text-amber-400">Stock Alerts</p>
                  <p className="text-sm text-amber-700 dark:text-amber-500">
                    {stats.outOfStock > 0 && `${stats.outOfStock} item(s) out of stock. `}
                    {stats.lowStock > 0 && `${stats.lowStock} item(s) running low. `}
                    Consider requesting from Central Store.
                  </p>
                </div>
                <Button asChild variant="outline" size="sm" className="ml-auto border-amber-400 text-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/30">
                  <Link href="/nursing/requests">Request Stock</Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Filters */}
        <Card>
          <CardContent className="p-4">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="md:col-span-2">
                <Label>Search</Label>
                <div className="relative mt-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search by name, generic name..."
                    value={searchQuery}
                    onChange={(e) => { setSearchQuery(e.target.value); setCurrentPage(1); }}
                    className="pl-10"
                  />
                </div>
              </div>
              <div>
                <Label>Category</Label>
                <Select value={categoryFilter} onValueChange={(v) => { setCategoryFilter(v); setCurrentPage(1); }}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent className="max-h-[300px]">
                    {categories.map(cat => (
                      <SelectItem key={cat.value} value={cat.value}>{cat.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Stock Status</Label>
                <Select value={stockFilter} onValueChange={(v) => { setStockFilter(v); setCurrentPage(1); }}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Status</SelectItem>
                    <SelectItem value="out">Out of Stock</SelectItem>
                    <SelectItem value="low">Low Stock</SelectItem>
                    <SelectItem value="normal">In Stock</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardContent>
        </Card>

        {refreshing && (
          <div className="flex justify-end">
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Updating...
            </span>
          </div>
        )}

        {/* Inventory List */}
        <div className="space-y-3">
          {loading ? (
            <Card>
              <CardContent className="p-8 text-center text-muted-foreground">
                <Loader2 className="h-12 w-12 mx-auto mb-4 animate-spin opacity-50" />
                <p>Loading ward stock...</p>
              </CardContent>
            </Card>
          ) : error ? (
            <Card>
              <CardContent className="p-8 text-center text-muted-foreground">
                <AlertTriangle className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p className="text-red-600 dark:text-red-400">{error}</p>
                <Button variant="outline" className="mt-4" onClick={() => loadInventory()}>Retry</Button>
              </CardContent>
            </Card>
          ) : inventory.length > 0 ? (
            inventory.map((med) => {
              const stockStatus = getStockStatus(med);
              return (
                <Card
                  key={med.id}
                  className={`border-l-4 hover:shadow-md transition-shadow ${
                    stockStatus === 'Out of Stock' ? 'border-l-red-500' :
                    stockStatus === 'Low Stock' ? 'border-l-amber-500' :
                    'border-l-teal-500'
                  }`}
                >
                  <CardContent className="py-3 px-4">
                    <div className="flex items-center gap-3">
                      <div className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${
                        stockStatus === 'Out of Stock' ? 'bg-red-100 dark:bg-red-900/30' :
                        stockStatus === 'Low Stock' ? 'bg-amber-100 dark:bg-amber-900/30' :
                        'bg-teal-100 dark:bg-teal-900/30'
                      }`}>
                        <Pill className={`h-4 w-4 ${
                          stockStatus === 'Out of Stock' ? 'text-red-600' :
                          stockStatus === 'Low Stock' ? 'text-amber-600' :
                          'text-teal-600'
                        }`} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap min-w-0">
                            <span className="font-semibold text-foreground truncate">{med.name}</span>
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0">{med.strength}</Badge>
                            <Badge variant="outline" className={`text-[10px] px-1.5 py-0 ${getStockColor(stockStatus)}`}>{stockStatus}</Badge>
                            <span className="text-[10px] font-medium text-muted-foreground">
                              {formatPackDisplay(med.currentStock, med.packSize)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => void openWithBatches(med, 'view')} title="View Details">
                              <Eye className="h-4 w-4 text-muted-foreground hover:text-primary" />
                            </Button>
                            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => void openWithBatches(med, 'batches')} title="View Receipts">
                              <Layers className="h-4 w-4 text-muted-foreground hover:text-teal-500" />
                            </Button>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 text-xs text-muted-foreground mt-1">
                          {med.genericName && <><span>{med.genericName}</span><span>•</span></>}
                          <span>{med.category}</span>
                          <span>•</span>
                          <span>{med.dosageForm}</span>
                          <span>•</span>
                          <span className={`flex items-center gap-1 ${getDaysUntilExpiry(med.expiryDate) <= 90 ? 'text-amber-600 dark:text-amber-400' : ''} ${getDaysUntilExpiry(med.expiryDate) < 0 ? 'text-red-600 dark:text-red-400' : ''}`}>
                            <Clock className="h-3 w-3" />
                            {getDaysUntilExpiry(med.expiryDate) < 0 ? 'Expired' :
                             getDaysUntilExpiry(med.expiryDate) <= 30 ? `${getDaysUntilExpiry(med.expiryDate)}d` :
                             med.expiryDate}
                          </span>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })
          ) : (
            <Card>
              <CardContent className="py-12 text-center">
                <Package className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-lg font-medium mb-1">No ward stock found</p>
                <p className="text-sm text-muted-foreground mb-4">Request medications from Central Store to get started</p>
                <Button asChild className="bg-teal-600 hover:bg-teal-700">
                  <Link href="/nursing/requests">Request from Central Store</Link>
                </Button>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Pagination */}
        {inventory.length > 0 && (
          <Card className="p-4">
            <StandardPagination
              currentPage={currentPage}
              totalItems={totalCount}
              itemsPerPage={itemsPerPage}
              onPageChange={setCurrentPage}
              onItemsPerPageChange={(newSize) => { setItemsPerPage(newSize); setCurrentPage(1); }}
              itemName="medications"
            />
          </Card>
        )}

        {/* View Details Modal */}
        <Dialog open={showViewModal} onOpenChange={setShowViewModal}>
          <DialogContent className={MODAL_SIZES.ml}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-3">
                <Pill className="h-5 w-5 text-teal-500" />
                {selectedMedication?.name}
              </DialogTitle>
            </DialogHeader>
            {selectedMedication && (
              <div className="space-y-4">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className={getStockColor(getStockStatus(selectedMedication))}>
                    {getStockStatus(selectedMedication)}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-4 bg-muted/50 rounded-lg p-4 text-sm">
                  <div><span className="text-muted-foreground">ID:</span> <span className="font-medium">{selectedMedication.id}</span></div>
                  <div><span className="text-muted-foreground">Generic Name:</span> <span className="font-medium">{selectedMedication.genericName}</span></div>
                  <div><span className="text-muted-foreground">Category:</span> <span className="font-medium">{selectedMedication.category}</span></div>
                  <div><span className="text-muted-foreground">Strength:</span> <span className="font-medium">{selectedMedication.strength}</span></div>
                  <div><span className="text-muted-foreground">Form:</span> <span className="font-medium">{selectedMedication.dosageForm}</span></div>
                  <div><span className="text-muted-foreground">Pack Size:</span> <span className="font-medium">{selectedMedication.packSize}</span></div>
                  <div><span className="text-muted-foreground">Manufacturer:</span> <span className="font-medium">{selectedMedication.manufacturer}</span></div>
                  <div><span className="text-muted-foreground">Last Restocked:</span> <span className="font-medium">{selectedMedication.lastRestocked}</span></div>
                </div>
                <div className="bg-muted/50 rounded-lg p-4">
                  <h4 className="font-medium mb-3">Stock Levels</h4>
                  <div className="grid grid-cols-2 gap-4 text-center">
                    <div>
                      <p className="text-2xl font-bold text-foreground">{formatPackDisplay(selectedMedication.currentStock, selectedMedication.packSize)}</p>
                      <p className="text-xs text-muted-foreground">Current</p>
                    </div>
                    <div>
                      <p className="text-2xl font-bold text-amber-600">{formatPackDisplay(selectedMedication.minimumStock, selectedMedication.packSize)}</p>
                      <p className="text-xs text-muted-foreground">Minimum</p>
                    </div>
                  </div>
                </div>
                <div className="bg-muted/50 rounded-lg p-4">
                  <h4 className="font-medium mb-2">Expiry</h4>
                  <p className="text-sm">
                    <span className="text-muted-foreground">Expiry Date:</span>{' '}
                    <span className="font-medium">{selectedMedication.expiryDate}</span>
                  </p>
                </div>
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowViewModal(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* View Receipts Modal */}
        <Dialog open={showBatchesModal} onOpenChange={setShowBatchesModal}>
          <DialogContent className={`${modalNoOverflow('ml')} flex flex-col`}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Layers className="h-5 w-5 text-teal-500" />
                Ward Receipts — {selectedMedication?.name}
              </DialogTitle>
              <DialogDescription>Transfer receipts from Central Store to Ward Care</DialogDescription>
            </DialogHeader>
            {selectedMedication && (
              <div className="overflow-y-auto max-h-[50vh] space-y-3">
                {selectedMedication.batches && selectedMedication.batches.length > 0 ? (
                  selectedMedication.batches.map((batch, idx) => {
                    const daysUntilExpiry = getDaysUntilExpiry(batch.expiryDate);
                    const isExpired = daysUntilExpiry < 0;
                    const isExpiringSoon = daysUntilExpiry >= 0 && daysUntilExpiry <= 90;
                    const sourceLabel =
                      batch.sourceFromCentralStore?.from_location || batch.supplier || '';
                    const requestId = batch.sourceFromCentralStore?.request_id || '';
                    const issuedDate = toApiDateFromInstant(batch.sourceFromCentralStore?.issued_at);
                    return (
                      <Card key={batch.id} className={`border-l-4 ${
                        isExpired ? 'border-l-red-500 bg-red-50/50 dark:bg-red-900/10' :
                        isExpiringSoon ? 'border-l-amber-500 bg-amber-50/50 dark:bg-amber-900/10' :
                        'border-l-teal-500'
                      }`}>
                        <CardContent className="py-3 px-4">
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-2">
                              <Hash className="h-4 w-4 text-muted-foreground" />
                              <span className="font-medium">{batch.batchNumber}</span>
                              {idx === 0 && <Badge variant="secondary" className="text-[10px]">Primary</Badge>}
                            </div>
                            <Badge className={getExpiryBadgeColor(batch.expiryDate)}>
                              {isExpired ? 'EXPIRED' : isExpiringSoon ? `Expires in ${daysUntilExpiry} days` : `Exp: ${batch.expiryDate}`}
                            </Badge>
                          </div>
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                            <div>
                              <span className="text-muted-foreground">Quantity:</span>{' '}
                              <span className="font-medium">{formatPackDisplay(Number(batch.quantity || 0), selectedMedication?.packSize)}</span>
                            </div>
                            <div>
                              <span className="text-muted-foreground">Received:</span>{' '}
                              <span className="font-medium">{batch.receivedDate}</span>
                            </div>
                            {sourceLabel ? (
                              <div>
                                <span className="text-muted-foreground">Source:</span>{' '}
                                <span className="font-medium">{sourceLabel}</span>
                              </div>
                            ) : null}
                            {requestId ? (
                              <div>
                                <span className="text-muted-foreground">Request:</span>{' '}
                                <span className="font-medium">{requestId}</span>
                              </div>
                            ) : null}
                          </div>
                          {batch.sourceFromCentralStore && issuedDate ? (
                            <div className="mt-2 text-xs">
                              <span className="text-muted-foreground">Issued:</span>{' '}
                              <span className="font-medium">{issuedDate}</span>
                            </div>
                          ) : null}
                        </CardContent>
                      </Card>
                    );
                  })
                ) : (
                  <div className="text-center py-8 text-muted-foreground">
                    <Package className="h-12 w-12 mx-auto mb-2" />
                    <p>No receipts available</p>
                  </div>
                )}
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowBatchesModal(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </DashboardLayout>
  );
}
