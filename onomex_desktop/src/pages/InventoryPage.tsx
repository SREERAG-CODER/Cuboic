import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import * as XLSX from 'xlsx'
import toast from 'react-hot-toast'
import { apiClient } from '../api/apiClient'
import { analyticsApi, type InventoryItemPrediction } from '../api/analytics'
import { useAuth } from '../contexts/AuthContext'
import { getErrorMessage } from '../utils/errors'
import { PosIcon } from '../components/PosIcons'

type ForecastRecord = Partial<InventoryItemPrediction> & {
  inventoryItemId?: string
  itemId?: string
  id?: string
  dailyBurnRate?: number
  burnRate?: number
  avgDailyUsage?: number
  avgDailyBurn?: number
  estimatedDaysLeft?: number
  daysUntilDepletion?: number
  projectedDepletionDays?: number
}

interface InventoryItem {
  id: string
  name: string
  sku?: string
  category?: string
  unit: string
  currentStock: number
  reorderPoint: number
  costPerUnit: number
}

type InvFilter = 'all' | 'restock' | 'low'

export default function InventoryPage() {
  const { user } = useAuth()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [items, setItems] = useState<InventoryItem[]>([])
  const [forecastMap, setForecastMap] = useState<Record<string, ForecastRecord>>({})
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<InvFilter>('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const pageSize = 10

  // Modals
  const [stockInItem, setStockInItem] = useState<InventoryItem | null>(null)
  const [stockInQty, setStockInQty] = useState('')
  const [stockInCost, setStockInCost] = useState('')
  const [stockInSupplier, setStockInSupplier] = useState('')

  const [adjustItem, setAdjustItem] = useState<InventoryItem | null>(null)
  const [adjustQty, setAdjustQty] = useState('')
  const [adjustReason, setAdjustReason] = useState('Wastage / Spoilage')

  const [forecastItem, setForecastItem] = useState<InventoryItem | null>(null)

  const [addOpen, setAddOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newCat, setNewCat] = useState('Produce')
  const [newUnit, setNewUnit] = useState('kg')
  const [newStock, setNewStock] = useState('0')
  const [newReorder, setNewReorder] = useState('5')
  const [newCost, setNewCost] = useState('0')
  const [newSku, setNewSku] = useState('')

  const loadInventory = useCallback(async () => {
    if (!user?.outletId) {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const [invRes, fcRes] = await Promise.allSettled([
        apiClient.get('/inventory/items', { params: { outletId: user.outletId } }),
        analyticsApi.getInventoryForecast(user.outletId, 60),
      ])

      if (invRes.status === 'fulfilled') {
        setItems(invRes.value.data || [])
      }
      if (fcRes.status === 'fulfilled' && fcRes.value) {
        const fcVal = fcRes.value as { items?: ForecastRecord[]; predictions?: ForecastRecord[] }
        const list = fcVal.items || fcVal.predictions || []
        const map: Record<string, ForecastRecord> = {}
        if (Array.isArray(list)) {
          list.forEach((p) => {
            const key = p.inventoryItemId || p.itemId || p.id
            if (key) map[key] = p
          })
        }
        setForecastMap(map)
      }
    } catch (err) {
      console.error('Inventory load error', err)
      toast.error('Failed to load inventory')
    } finally {
      setLoading(false)
    }
  }, [user?.outletId])

  useEffect(() => {
    loadInventory()
  }, [loadInventory])

  const enriched = useMemo(() => {
    return items.map((item) => {
      const pred = forecastMap[item.id]
      const burnRate = Number(pred?.dailyBurnRate ?? pred?.avgDailyUsage ?? pred?.burnRate ?? 0)
      const daysLeft =
        pred?.estimatedDaysLeft !== undefined
          ? Number(pred.estimatedDaysLeft)
          : pred?.daysUntilStockout !== undefined
          ? Number(pred.daysUntilStockout)
          : burnRate > 0
          ? Math.round((item.currentStock / burnRate) * 10) / 10
          : item.currentStock <= 0
          ? 0
          : 99
      const isLow = item.currentStock <= item.reorderPoint
      const isUrgent = daysLeft <= 3 || item.currentStock <= 0
      return { ...item, burnRate, daysLeft, isLow, isUrgent, pred }
    })
  }, [items, forecastMap])

  const totalCapital = enriched.reduce(
    (sum, i) => sum + Number(i.currentStock || 0) * Number(i.costPerUnit || 0),
    0
  )
  const urgentCount = enriched.filter((i) => i.isUrgent).length
  const lowCount = enriched.filter((i) => i.isLow).length

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return enriched.filter((i) => {
      if (filter === 'restock' && !i.isUrgent) return false
      if (filter === 'low' && !i.isLow) return false
      if (q) {
        return (
          i.name.toLowerCase().includes(q) ||
          (i.sku || '').toLowerCase().includes(q) ||
          (i.category || '').toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [enriched, filter, search])

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const paged = filtered.slice((page - 1) * pageSize, page * pageSize)

  const handleStockInSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!stockInItem) return
    try {
      await apiClient.post(`/inventory/items/${stockInItem.id}/stock-in`, {
        quantity: Number(stockInQty),
        unitCost: stockInCost ? Number(stockInCost) : stockInItem.costPerUnit,
        supplierName: stockInSupplier || undefined,
      })
      toast.success(`Added ${stockInQty} ${stockInItem.unit} to ${stockInItem.name}`)
      setStockInItem(null)
      setStockInQty('')
      setStockInCost('')
      setStockInSupplier('')
      loadInventory()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Stock-in failed'))
    }
  }

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!adjustItem) return
    try {
      await apiClient.post(`/inventory/items/${adjustItem.id}/adjust`, {
        quantity: Number(adjustQty),
        reason: adjustReason,
      })
      toast.success(`Adjusted ${adjustItem.name} stock`)
      setAdjustItem(null)
      setAdjustQty('')
      loadInventory()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Stock adjustment failed'))
    }
  }

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newName.trim() || !user?.outletId) return
    try {
      await apiClient.post('/inventory/items', {
        outletId: user.outletId,
        name: newName.trim(),
        category: newCat.trim() || 'General',
        unit: newUnit.trim() || 'kg',
        currentStock: Number(newStock || 0),
        reorderPoint: Number(newReorder || 5),
        costPerUnit: Number(newCost || 0),
        sku: newSku.trim() || undefined,
      })
      toast.success('Ingredient added')
      setAddOpen(false)
      setNewName('')
      setNewSku('')
      loadInventory()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Failed to add ingredient'))
    }
  }

  const handleDelete = async (item: InventoryItem) => {
    if (!window.confirm(`Delete "${item.name}" from inventory?`)) return
    try {
      await apiClient.delete(`/inventory/items/${item.id}`)
      toast.success('Deleted ingredient')
      loadInventory()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Delete failed'))
    }
  }

  const handleExport = () => {
    const rows = enriched.map((i) => ({
      Name: i.name,
      SKU: i.sku || '',
      Category: i.category || 'General',
      Unit: i.unit,
      CurrentStock: i.currentStock,
      ReorderPoint: i.reorderPoint,
      CostPerUnit: i.costPerUnit,
      BurnPerDay: i.burnRate,
      DaysLeft: i.daysLeft >= 99 ? '99+' : i.daysLeft,
    }))
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Inventory')
    XLSX.writeFile(wb, `onomex-inventory-${new Date().toISOString().split('T')[0]}.xlsx`)
    toast.success('Inventory exported to Excel')
  }

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !user?.outletId) return
    try {
      const buf = await file.arrayBuffer()
      const wb = XLSX.read(buf)
      const ws = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws)
      const payload = rows.map((r) => ({
        name: r.Name || r.name,
        sku: r.SKU || r.sku || undefined,
        category: r.Category || r.category || 'General',
        unit: r.Unit || r.unit || 'kg',
        currentStock: Number(r.CurrentStock ?? r.currentStock ?? 0),
        reorderPoint: Number(r.ReorderPoint ?? r.reorderPoint ?? 5),
        costPerUnit: Number(r.CostPerUnit ?? r.costPerUnit ?? 0),
      }))
      await apiClient.patch('/inventory/items/bulk', payload, {
        params: { outletId: user.outletId },
      })
      toast.success(`Imported ${payload.length} items`)
      loadInventory()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Bulk import failed'))
    } finally {
      e.target.value = ''
    }
  }

  return (
    <div>
      {/* Top 3 KPI Cards */}
      <div className="g4 kd" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="sh">
            <span className="ti" style={{ '--c': '#5a9a14' } as CSSProperties}>
              <PosIcon name="cash" size={20} />
            </span>
            <span>Total Capital Value</span>
          </div>
          <div className="sv">₹{Math.round(totalCapital).toLocaleString('en-IN')}</div>
          <div className="sd">
            <span>{items.length} tracked ingredients</span>
          </div>
        </div>

        <div className="card">
          <div className="sh">
            <span className="ti" style={{ '--c': '#e5484d' } as CSSProperties}>
              <PosIcon name="clock" size={20} />
            </span>
            <span>Restock Urgency (≤3d)</span>
          </div>
          <div className="sv">{urgentCount}</div>
          <div className="sd">
            <span className={urgentCount > 0 ? 'dn' : 'up'}>
              {urgentCount > 0 ? 'Immediate PO needed' : 'Healthy runway'}
            </span>
          </div>
        </div>

        <div className="card">
          <div className="sh">
            <span className="ti" style={{ '--c': '#f06a1d' } as CSSProperties}>
              <PosIcon name="inventory" size={20} />
            </span>
            <span>Low Stock (≤ Reorder)</span>
          </div>
          <div className="sv">{lowCount}</div>
          <div className="sd">
            <span>Below threshold alert</span>
          </div>
        </div>
      </div>

      {/* Inventory Panel */}
      <div className="pm">
        <div className="ptb">
          <h3 style={{ margin: 0 }}>Inventory List</h3>

          <div className="srch">
            <PosIcon name="search" size={16} />
            <input
              type="text"
              placeholder="Search item, SKU or category..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setPage(1)
              }}
            />
          </div>

          <button type="button" className="btn o" onClick={handleExport}>
            <PosIcon name="download" size={16} />
            <span>Export</span>
          </button>

          <button
            type="button"
            className="btn o"
            onClick={() => fileInputRef.current?.click()}
          >
            <PosIcon name="upload" size={16} />
            <span>Import</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            style={{ display: 'none' }}
            onChange={handleImportFile}
          />

          <button type="button" className="btn" onClick={() => setAddOpen(true)}>
            + Add Ingredient
          </button>
        </div>

        <div className="pbody">
          <div className="vn" aria-label="Stock Filters">
            <button
              type="button"
              className={filter === 'all' ? 'on' : ''}
              onClick={() => {
                setFilter('all')
                setPage(1)
              }}
            >
              <PosIcon name="all" size={20} />
              <span>All ({items.length})</span>
            </button>
            <button
              type="button"
              className={filter === 'restock' ? 'on' : ''}
              onClick={() => {
                setFilter('restock')
                setPage(1)
              }}
            >
              <PosIcon name="clock" size={20} />
              <span>Restock ({urgentCount})</span>
            </button>
            <button
              type="button"
              className={filter === 'low' ? 'on' : ''}
              onClick={() => {
                setFilter('low')
                setPage(1)
              }}
            >
              <PosIcon name="inventory" size={20} />
              <span>Low ({lowCount})</span>
            </button>
          </div>

          <div className="oc">
            <div className="scr">
              <table>
                <thead>
                  <tr>
                    <th>Ingredient</th>
                    <th>Current Stock</th>
                    <th>Burn / Day</th>
                    <th>Days Left</th>
                    <th>Reorder Pt</th>
                    <th>Unit Cost</th>
                    <th>Status</th>
                    <th className="ra">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={8}>
                        <div className="empty">Loading inventory...</div>
                      </td>
                    </tr>
                  ) : paged.length === 0 ? (
                    <tr>
                      <td colSpan={8}>
                        <div className="empty">No inventory items match this view.</div>
                      </td>
                    </tr>
                  ) : (
                    paged.map((item) => {
                      const init = item.name.slice(0, 2).toUpperCase()
                      return (
                        <tr key={item.id}>
                          <td className="c1" data-l="Ingredient">
                            <span className="av">{init}</span>
                            <div className="nm">
                              <b>{item.name}</b>
                              <small style={{ color: 'var(--mu)' }}>
                                {item.category || 'General'}
                                {item.sku ? ` · ${item.sku}` : ''}
                              </small>
                            </div>
                          </td>
                          <td data-l="Stock">
                            <b>
                              {item.currentStock} {item.unit}
                            </b>
                          </td>
                          <td data-l="Burn">
                            {item.burnRate > 0 ? `${item.burnRate.toFixed(1)} ${item.unit}/d` : '—'}
                          </td>
                          <td data-l="Days Left">
                            {item.daysLeft >= 99 ? '99+ d' : `${item.daysLeft} d`}
                          </td>
                          <td data-l="Reorder">
                            {item.reorderPoint} {item.unit}
                          </td>
                          <td data-l="Cost">₹{Number(item.costPerUnit || 0).toFixed(0)}</td>
                          <td data-l="Status">
                            <span
                              className={
                                item.isUrgent ? 'pl r' : item.isLow ? 'pl o' : 'pl'
                              }
                            >
                              {item.isUrgent ? 'Critical' : item.isLow ? 'Low Stock' : 'Optimal'}
                            </span>
                          </td>
                          <td className="ra" data-l="Actions">
                            <button
                              type="button"
                              className="ib2"
                              title="Stock In (+)"
                              onClick={() => {
                                setStockInItem(item)
                                setStockInCost(String(item.costPerUnit || 0))
                              }}
                            >
                              <PosIcon name="plus" size={16} />
                            </button>
                            <button
                              type="button"
                              className="ib2"
                              title="Adjust Stock"
                              onClick={() => {
                                setAdjustItem(item)
                                setAdjustQty(String(item.currentStock))
                              }}
                            >
                              <PosIcon name="sliders" size={16} />
                            </button>
                            <button
                              type="button"
                              className="ib2"
                              title="14-Day Forecast"
                              onClick={() => setForecastItem(item)}
                            >
                              <PosIcon name="eye" size={16} />
                            </button>
                            <button
                              type="button"
                              className="ib2"
                              style={{ color: 'var(--rd)' }}
                              title="Delete"
                              onClick={() => handleDelete(item)}
                            >
                              <PosIcon name="trash" size={16} />
                            </button>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="pg">
              <span>
                Page {page} of {totalPages}
              </span>
              <div>
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  ‹
                </button>
                <button type="button" className="on">
                  {page}
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  ›
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Stock In Modal */}
      {stockInItem && (
        <div className="mb2" onClick={() => setStockInItem(null)}>
          <div className="md" onClick={(e) => e.stopPropagation()}>
            <div className="mh">
              <h3 style={{ margin: 0 }}>Stock In · {stockInItem.name}</h3>
              <button type="button" className="mx" onClick={() => setStockInItem(null)}>
                <PosIcon name="x" size={18} />
              </button>
            </div>
            <form onSubmit={handleStockInSubmit}>
              <div className="mbd fl">
                <label style={{ marginTop: 0 }}>Quantity to Add ({stockInItem.unit})</label>
                <input
                  type="number"
                  step="any"
                  required
                  autoFocus
                  value={stockInQty}
                  onChange={(e) => setStockInQty(e.target.value)}
                />
                <label>Unit Cost (₹)</label>
                <input
                  type="number"
                  step="any"
                  value={stockInCost}
                  onChange={(e) => setStockInCost(e.target.value)}
                />
                <label>Supplier / Invoice Ref</label>
                <input
                  type="text"
                  placeholder="Optional supplier note"
                  value={stockInSupplier}
                  onChange={(e) => setStockInSupplier(e.target.value)}
                />
              </div>
              <div className="mf">
                <button type="button" className="btn o" onClick={() => setStockInItem(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn">
                  Confirm Stock In
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Adjust Stock Modal */}
      {adjustItem && (
        <div className="mb2" onClick={() => setAdjustItem(null)}>
          <div className="md" onClick={(e) => e.stopPropagation()}>
            <div className="mh">
              <h3 style={{ margin: 0 }}>Adjust Stock · {adjustItem.name}</h3>
              <button type="button" className="mx" onClick={() => setAdjustItem(null)}>
                <PosIcon name="x" size={18} />
              </button>
            </div>
            <form onSubmit={handleAdjustSubmit}>
              <div className="mbd fl">
                <label style={{ marginTop: 0 }}>New Stock Quantity ({adjustItem.unit})</label>
                <input
                  type="number"
                  step="any"
                  required
                  autoFocus
                  value={adjustQty}
                  onChange={(e) => setAdjustQty(e.target.value)}
                />
                <label>Reason</label>
                <select value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)}>
                  <option value="Wastage / Spoilage">Wastage / Spoilage</option>
                  <option value="Audit Reconciliation">Audit Reconciliation</option>
                  <option value="Manual Correction">Manual Correction</option>
                </select>
              </div>
              <div className="mf">
                <button type="button" className="btn o" onClick={() => setAdjustItem(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn">
                  Save Adjustment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Ingredient Modal */}
      {addOpen && (
        <div className="mb2" onClick={() => setAddOpen(false)}>
          <div className="md" onClick={(e) => e.stopPropagation()}>
            <div className="mh">
              <h3 style={{ margin: 0 }}>Add Ingredient</h3>
              <button type="button" className="mx" onClick={() => setAddOpen(false)}>
                <PosIcon name="x" size={18} />
              </button>
            </div>
            <form onSubmit={handleAddSubmit}>
              <div className="mbd fl">
                <label style={{ marginTop: 0 }}>Ingredient Name</label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="e.g. Mozzarella Cheese"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
                <div className="f2">
                  <div>
                    <label>Category</label>
                    <input value={newCat} onChange={(e) => setNewCat(e.target.value)} />
                  </div>
                  <div>
                    <label>Unit</label>
                    <select value={newUnit} onChange={(e) => setNewUnit(e.target.value)}>
                      <option value="kg">kg</option>
                      <option value="g">g</option>
                      <option value="L">L</option>
                      <option value="ml">ml</option>
                      <option value="pcs">pcs</option>
                    </select>
                  </div>
                </div>
                <div className="f2">
                  <div>
                    <label>Initial Stock</label>
                    <input
                      type="number"
                      step="any"
                      value={newStock}
                      onChange={(e) => setNewStock(e.target.value)}
                    />
                  </div>
                  <div>
                    <label>Reorder Point</label>
                    <input
                      type="number"
                      step="any"
                      value={newReorder}
                      onChange={(e) => setNewReorder(e.target.value)}
                    />
                  </div>
                </div>
                <div className="f2">
                  <div>
                    <label>Cost Per Unit (₹)</label>
                    <input
                      type="number"
                      step="any"
                      value={newCost}
                      onChange={(e) => setNewCost(e.target.value)}
                    />
                  </div>
                  <div>
                    <label>SKU (Optional)</label>
                    <input value={newSku} onChange={(e) => setNewSku(e.target.value)} />
                  </div>
                </div>
              </div>
              <div className="mf">
                <button type="button" className="btn o" onClick={() => setAddOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn">
                  Create Ingredient
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 14-Day Depletion Forecast Modal */}
      {forecastItem && (
        <div className="mb2" onClick={() => setForecastItem(null)}>
          <div className="md wide" onClick={(e) => e.stopPropagation()}>
            <div className="mh">
              <div>
                <h3 style={{ margin: 0 }}>AI Predictive Depletion · {forecastItem.name}</h3>
                <small style={{ color: 'var(--mu)' }}>14-day projected runway</small>
              </div>
              <button type="button" className="mx" onClick={() => setForecastItem(null)}>
                <PosIcon name="x" size={18} />
              </button>
            </div>
            <div className="mbd">
              {(() => {
                const pred = forecastMap[forecastItem.id]
                const burn = Number(pred?.dailyBurnRate ?? pred?.avgDailyUsage ?? 0.5)
                const days = Array.from({ length: 14 }, (_, d) => ({
                  day: `D+${d + 1}`,
                  level: Math.max(0, forecastItem.currentStock - burn * d),
                }))
                const maxLevel = Math.max(forecastItem.currentStock, forecastItem.reorderPoint, 1)
                return (
                  <>
                    <div className="rsum" style={{ marginBottom: 16 }}>
                      <div>
                        <small>Current Stock</small>
                        <b>
                          {forecastItem.currentStock} {forecastItem.unit}
                        </b>
                      </div>
                      <div>
                        <small>Daily Burn</small>
                        <b>
                          {burn.toFixed(1)} {forecastItem.unit}
                        </b>
                      </div>
                      <div>
                        <small>Reorder At</small>
                        <b>
                          {forecastItem.reorderPoint} {forecastItem.unit}
                        </b>
                      </div>
                      <div>
                        <small>Unit Cost</small>
                        <b>₹{forecastItem.costPerUnit}</b>
                      </div>
                    </div>

                    <div className="bars" style={{ height: 180 }}>
                      {days.map((d) => {
                        const hPct = Math.max(4, Math.round((d.level / maxLevel) * 100))
                        return (
                          <i
                            key={d.day}
                            style={{
                              height: `${hPct}%`,
                              background:
                                d.level <= forecastItem.reorderPoint ? 'var(--rd)' : 'var(--pr)',
                            }}
                            title={`${d.day}: ${d.level.toFixed(1)} ${forecastItem.unit}`}
                          />
                        )
                      })}
                    </div>
                    <div className="xs">
                      <span>Today</span>
                      <span>Day 7</span>
                      <span>Day 14</span>
                    </div>
                  </>
                )
              })()}
            </div>
            <div className="mf">
              <button type="button" className="btn" onClick={() => setForecastItem(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
