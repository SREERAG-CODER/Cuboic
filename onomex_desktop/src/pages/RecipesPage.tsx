import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import toast from 'react-hot-toast'
import { apiClient } from '../api/apiClient'
import { useAuth } from '../contexts/AuthContext'
import { getErrorMessage } from '../utils/errors'
import { HexBadge, PosIcon } from '../components/PosIcons'

interface RawRecipeIngredient {
  inventoryItemId?: string
  quantityRequired?: number
  quantity?: number
  inventoryItem?: InventoryItem
}

interface RawRecipe {
  id: string
  menuItemId?: string
  instructions?: string
  ingredients?: RawRecipeIngredient[]
}

interface MenuItem {
  id: string
  name: string
  price: number
  categoryId?: string
  category?: { id: string; name: string }
}

interface InventoryItem {
  id: string
  name: string
  unit: string
  costPerUnit: number
  currentStock: number
}

interface BomEntry {
  inventoryItemId: string
  quantityRequired: number
  inventoryItem?: InventoryItem
}

interface RecipeData {
  id?: string
  menuItemId: string
  instructions?: string
  ingredients: BomEntry[]
}

export default function RecipesPage() {
  const { user } = useAuth()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [menuItems, setMenuItems] = useState<MenuItem[]>([])
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([])
  const [recipeMap, setRecipeMap] = useState<Record<string, RecipeData>>({})
  const [loading, setLoading] = useState(true)

  const [activeCat, setActiveCat] = useState('ALL')
  const [search, setSearch] = useState('')

  // Edit Recipe BOM Modal
  const [editingDish, setEditingDish] = useState<MenuItem | null>(null)
  const [bomRows, setBomRows] = useState<BomEntry[]>([])
  const [instructions, setInstructions] = useState('')
  const [addInvId, setAddInvId] = useState('')
  const [addInvQty, setAddInvQty] = useState('1')
  const [savingBom, setSavingBom] = useState(false)

  // New Recipe / Menu Dish Modal
  const [newDishOpen, setNewDishOpen] = useState(false)
  const [newDishName, setNewDishName] = useState('')
  const [newDishPrice, setNewDishPrice] = useState('')
  const [newDishCat, setNewDishCat] = useState('Main Course')

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const rId = user?.restaurantId
      const oId = user?.outletId
      const [menuRes, invRes, recRes] = await Promise.allSettled([
        apiClient.get('/menu', { params: { restaurantId: rId } }),
        apiClient.get('/inventory/items', { params: { outletId: oId } }),
        apiClient.get('/recipes', { params: { restaurantId: rId } }),
      ])

      const loadedMenu: MenuItem[] = menuRes.status === 'fulfilled' ? menuRes.value.data || [] : []
      const loadedInv: InventoryItem[] = invRes.status === 'fulfilled' ? invRes.value.data || [] : []
      setMenuItems(loadedMenu)
      setInventoryItems(loadedInv)
      if (loadedInv.length > 0 && !addInvId) setAddInvId(loadedInv[0].id)

      const map: Record<string, RecipeData> = {}
      if (recRes.status === 'fulfilled' && Array.isArray(recRes.value.data)) {
        ;(recRes.value.data as RawRecipe[]).forEach((r) => {
          if (r.menuItemId) {
            map[r.menuItemId] = {
              id: r.id,
              menuItemId: r.menuItemId,
              instructions: r.instructions || '',
              ingredients: (r.ingredients || []).map((ing) => ({
                inventoryItemId: ing.inventoryItemId || ing.inventoryItem?.id || '',
                quantityRequired: Number(ing.quantityRequired ?? ing.quantity ?? 0),
                inventoryItem: ing.inventoryItem,
              })),
            }
          }
        })
      }
      setRecipeMap(map)
    } catch (err) {
      console.error('Recipes load error', err)
      toast.error('Failed to load recipes & menu')
    } finally {
      setLoading(false)
    }
  }, [user?.restaurantId, user?.outletId])

  useEffect(() => {
    loadData()
  }, [loadData])

  const invById = useMemo(() => {
    const m = new Map<string, InventoryItem>()
    inventoryItems.forEach((i) => m.set(i.id, i))
    return m
  }, [inventoryItems])

  const dishStats = useMemo(() => {
    return menuItems.map((dish) => {
      const rec = recipeMap[dish.id]
      const ingredients = rec?.ingredients || []
      const cost = ingredients.reduce((s, ing) => {
        const inv = ing.inventoryItem || invById.get(ing.inventoryItemId)
        return s + Number(inv?.costPerUnit || 0) * Number(ing.quantityRequired || 0)
      }, 0)
      const price = Number(dish.price || 0)
      const profit = Math.max(0, price - cost)
      const marginPct = price > 0 ? Math.round((profit / price) * 100) : 0
      const hasMissingStock = ingredients.some((ing) => {
        const inv = ing.inventoryItem || invById.get(ing.inventoryItemId)
        return !inv || inv.currentStock <= 0
      })
      const catName = dish.category?.name || 'Menu Items'
      return {
        dish,
        catName,
        ingredients,
        cost,
        price,
        profit,
        marginPct,
        hasMissingStock,
      }
    })
  }, [menuItems, recipeMap, invById])

  const categories = useMemo(
    () => Array.from(new Set(dishStats.map((d) => d.catName))),
    [dishStats]
  )

  const avgMargin = useMemo(() => {
    const withCost = dishStats.filter((d) => d.ingredients.length > 0)
    if (withCost.length === 0) return 0
    return Math.round(withCost.reduce((s, d) => s + d.marginPct, 0) / withCost.length)
  }, [dishStats])

  const missingBomCount = dishStats.filter((d) => d.ingredients.length === 0).length

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return dishStats.filter((d) => {
      if (activeCat !== 'ALL' && d.catName !== activeCat) return false
      if (q && !d.dish.name.toLowerCase().includes(q) && !d.catName.toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [dishStats, activeCat, search])

  const grouped = useMemo(() => {
    const map = new Map<string, typeof filtered>()
    filtered.forEach((d) => {
      if (!map.has(d.catName)) map.set(d.catName, [])
      map.get(d.catName)!.push(d)
    })
    return Array.from(map.entries())
  }, [filtered])

  const openEditor = async (dish: MenuItem) => {
    setEditingDish(dish)
    const cached = recipeMap[dish.id]
    if (cached) {
      setBomRows(cached.ingredients)
      setInstructions(cached.instructions || '')
      return
    }
    try {
      const res = await apiClient.get(`/recipes/menu-item/${dish.id}`)
      const rec = res.data
      if (rec) {
        setBomRows(
          ((rec as RawRecipe).ingredients || []).map((ing) => ({
            inventoryItemId: ing.inventoryItemId || ing.inventoryItem?.id || '',
            quantityRequired: Number(ing.quantityRequired ?? ing.quantity ?? 0),
            inventoryItem: ing.inventoryItem,
          }))
        )
        setInstructions(rec.instructions || '')
      } else {
        setBomRows([])
        setInstructions('')
      }
    } catch {
      setBomRows([])
      setInstructions('')
    }
  }

  const handleAddBomIngredient = () => {
    if (!addInvId) return
    const qty = Math.max(0.01, Number(addInvQty || 1))
    setBomRows((prev) => {
      const existing = prev.findIndex((r) => r.inventoryItemId === addInvId)
      if (existing >= 0) {
        const next = [...prev]
        next[existing] = {
          ...next[existing],
          quantityRequired: next[existing].quantityRequired + qty,
        }
        return next
      }
      return [
        ...prev,
        {
          inventoryItemId: addInvId,
          quantityRequired: qty,
          inventoryItem: invById.get(addInvId),
        },
      ]
    })
  }

  const handleSaveBom = async () => {
    if (!editingDish) return
    setSavingBom(true)
    try {
      await apiClient.post('/recipes', {
        menuItemId: editingDish.id,
        instructions,
        ingredients: bomRows.map((r) => ({
          inventoryItemId: r.inventoryItemId,
          quantityRequired: Number(r.quantityRequired),
        })),
      })
      toast.success(`Recipe saved for ${editingDish.name}`)
      setEditingDish(null)
      loadData()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Failed to save recipe'))
    } finally {
      setSavingBom(false)
    }
  }

  const handleCreateDish = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newDishName.trim()) return
    try {
      let categoryId: string | undefined
      const catMatch = menuItems.find(
        (m) => m.category?.name?.toLowerCase() === newDishCat.trim().toLowerCase()
      )?.category?.id
      if (catMatch) {
        categoryId = catMatch
      } else {
        const catRes = await apiClient.post('/categories', {
          name: newDishCat.trim() || 'Main Course',
        })
        categoryId = catRes.data?.id
      }

      const menuRes = await apiClient.post('/menu', {
        name: newDishName.trim(),
        price: Number(newDishPrice || 0),
        categoryId,
        isAvailable: true,
      })
      toast.success(`Created dish "${newDishName}"`)
      setNewDishOpen(false)
      setNewDishName('')
      setNewDishPrice('')
      await loadData()
      if (menuRes.data) openEditor(menuRes.data)
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Failed to create dish'))
    }
  }

  const handleExportMenu = () => {
    const rows = dishStats.map((d) => ({
      Dish: d.dish.name,
      Category: d.catName,
      Price: d.price,
      Cost: Number(d.cost.toFixed(2)),
      MarginPct: d.marginPct,
      Ingredients: d.ingredients.length,
    }))
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Menu')
    XLSX.writeFile(wb, `onomex-recipes-${new Date().toISOString().split('T')[0]}.xlsx`)
    toast.success('Menu exported to Excel')
  }

  const handleImportMenu = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !user?.restaurantId) return
    try {
      const buf = await file.arrayBuffer()
      const wb = XLSX.read(buf)
      const ws = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws)
      const payload = rows.map((r) => ({
        name: r.Dish || r.Name || r.name,
        categoryName: r.Category || r.category || 'General',
        price: Number(r.Price ?? r.price ?? 0),
      }))
      await apiClient.patch('/menu/bulk', payload, {
        params: { restaurantId: user.restaurantId },
      })
      toast.success(`Imported ${payload.length} menu items`)
      loadData()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Bulk menu import failed'))
    } finally {
      e.target.value = ''
    }
  }

  const modalCost = bomRows.reduce((s, r) => {
    const inv = r.inventoryItem || invById.get(r.inventoryItemId)
    return s + Number(inv?.costPerUnit || 0) * Number(r.quantityRequired || 0)
  }, 0)
  const modalPrice = Number(editingDish?.price || 0)
  const modalProfit = Math.max(0, modalPrice - modalCost)
  const modalMargin = modalPrice > 0 ? Math.round((modalProfit / modalPrice) * 100) : 0

  return (
    <div className="pm">
      <div className="ptb">
        <div className="chs" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <div className="chp">
            <HexBadge color="#5a9a14" />
            <span>Total Recipes</span>
            <b>{menuItems.length}</b>
          </div>
          <div className="chp">
            <HexBadge color="#2f8fd0" />
            <span>Avg Margin</span>
            <b>{avgMargin}%</b>
          </div>
          <div className="chp">
            <HexBadge color="#f06a1d" />
            <span>No Ingredients</span>
            <b>{missingBomCount}</b>
          </div>
        </div>

        <div className="srch">
          <PosIcon name="search" size={16} />
          <input
            type="text"
            placeholder="Search recipes..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <button type="button" className="btn o" onClick={handleExportMenu}>
          <PosIcon name="download" size={16} />
          <span>Export Menu</span>
        </button>

        <button
          type="button"
          className="btn o"
          onClick={() => fileInputRef.current?.click()}
        >
          <PosIcon name="upload" size={16} />
          <span>Import Menu</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          style={{ display: 'none' }}
          onChange={handleImportMenu}
        />

        <button type="button" className="btn" onClick={() => setNewDishOpen(true)}>
          + New Recipe
        </button>
      </div>

      <div className="pbody">
        <div className="vn" aria-label="Recipe Categories">
          <button
            type="button"
            className={activeCat === 'ALL' ? 'on' : ''}
            onClick={() => setActiveCat('ALL')}
          >
            <PosIcon name="all" size={20} />
            <span>All</span>
          </button>
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              className={activeCat === c ? 'on' : ''}
              onClick={() => setActiveCat(c)}
            >
              <PosIcon name="recipes" size={18} />
              <span>{c}</span>
            </button>
          ))}
        </div>

        <div className="oc">
          {loading ? (
            <div className="empty">Loading recipes...</div>
          ) : grouped.length === 0 ? (
            <div className="empty">No dishes match your filter.</div>
          ) : (
            grouped.map(([cat, list]) => (
              <div key={cat}>
                <div className="sec">
                  <h3>{cat}</h3>
                  <small>{list.length} dishes</small>
                </div>
                <div className="rg">
                  {list.map((d) => (
                    <div
                      key={d.dish.id}
                      className={`rcd ${editingDish?.id === d.dish.id ? 'sel' : ''}`}
                      tabIndex={0}
                      onClick={() => openEditor(d.dish)}
                    >
                      <div className="top">
                        <div className="em">🍲</div>
                        <div>
                          <b>{d.dish.name}</b>
                          <div className="pr">₹{d.price}</div>
                        </div>
                        <span
                          className={
                            d.ingredients.length === 0
                              ? 'pl o'
                              : d.marginPct >= 60
                              ? 'pl'
                              : d.marginPct >= 35
                              ? 'pl b'
                              : 'pl r'
                          }
                        >
                          {d.ingredients.length === 0 ? 'No BOM' : `${d.marginPct}%`}
                        </span>
                      </div>

                      <div className="cp">
                        <span>
                          Cost: <b>₹{Math.round(d.cost)}</b>
                        </span>
                        <span>
                          Profit: <b>₹{Math.round(d.profit)}</b>
                        </span>
                      </div>

                      <div className="prog">
                        <i style={{ width: `${Math.min(100, Math.max(4, d.marginPct))}%` }} />
                      </div>

                      <div className="cp">
                        <small style={{ color: d.hasMissingStock ? 'var(--rd)' : 'var(--mu)' }}>
                          {d.ingredients.length} ingredients
                        </small>
                        <PosIcon name="pencil" size={14} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* BOM Editor Modal */}
      {editingDish && (
        <div className="mb2" onClick={() => setEditingDish(null)}>
          <div className="md wide" onClick={(e) => e.stopPropagation()}>
            <div className="mh">
              <div>
                <h3 style={{ margin: 0 }}>Recipe BOM · {editingDish.name}</h3>
                <small style={{ color: 'var(--mu)' }}>
                  Map ingredients to track real-time plate cost &amp; margins
                </small>
              </div>
              <button type="button" className="mx" onClick={() => setEditingDish(null)}>
                <PosIcon name="x" size={18} />
              </button>
            </div>

            <div className="mbd">
              <div className="rsum" style={{ marginBottom: 16 }}>
                <div>
                  <small>Selling Price</small>
                  <b>₹{modalPrice}</b>
                </div>
                <div>
                  <small>BOM Cost</small>
                  <b>₹{modalCost.toFixed(2)}</b>
                </div>
                <div>
                  <small>Gross Profit</small>
                  <b style={{ color: 'var(--pr)' }}>₹{modalProfit.toFixed(2)}</b>
                </div>
                <div>
                  <small>Margin</small>
                  <b>{modalMargin}%</b>
                </div>
              </div>

              {bomRows.length === 0 ? (
                <div className="empty" style={{ marginBottom: 12 }}>
                  No ingredients mapped yet. Add ingredients below.
                </div>
              ) : (
                bomRows.map((row, idx) => {
                  const inv = row.inventoryItem || invById.get(row.inventoryItemId)
                  const lineCost = Number(inv?.costPerUnit || 0) * Number(row.quantityRequired || 0)
                  return (
                    <div key={row.inventoryItemId + idx} className="bomr">
                      <div className="bn">
                        <b>{inv?.name || 'Ingredient'}</b>
                        <small style={{ color: 'var(--mu)' }}>
                          ₹{inv?.costPerUnit || 0} / {inv?.unit || 'unit'}
                        </small>
                      </div>
                      <div className="bqt">
                        <input
                          type="number"
                          step="any"
                          className="qi"
                          value={row.quantityRequired}
                          onChange={(e) => {
                            const v = Number(e.target.value || 0)
                            setBomRows((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, quantityRequired: v } : r))
                            )
                          }}
                        />
                        <span>{inv?.unit || ''}</span>
                      </div>
                      <div className="bc">₹{lineCost.toFixed(1)}</div>
                      <button
                        type="button"
                        className="ib2"
                        style={{ color: 'var(--rd)' }}
                        onClick={() =>
                          setBomRows((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <PosIcon name="trash" size={15} />
                      </button>
                    </div>
                  )
                })
              )}

              <div className="addr">
                <select value={addInvId} onChange={(e) => setAddInvId(e.target.value)}>
                  {inventoryItems.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name} ({i.unit}) · ₹{i.costPerUnit}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="any"
                  className="qi"
                  value={addInvQty}
                  onChange={(e) => setAddInvQty(e.target.value)}
                />
                <button type="button" className="btn o" onClick={handleAddBomIngredient}>
                  + Add
                </button>
              </div>

              <div className="fl" style={{ marginTop: 14 }}>
                <label>Chef Prep Instructions</label>
                <textarea
                  className="ta3"
                  placeholder="Optional plating or cooking instructions..."
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                />
              </div>
            </div>

            <div className="mf">
              <button type="button" className="btn o" onClick={() => setEditingDish(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn"
                disabled={savingBom}
                onClick={handleSaveBom}
              >
                {savingBom ? 'Saving...' : 'Save recipe'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New Dish Modal */}
      {newDishOpen && (
        <div className="mb2" onClick={() => setNewDishOpen(false)}>
          <div className="md" onClick={(e) => e.stopPropagation()}>
            <div className="mh">
              <h3 style={{ margin: 0 }}>New Recipe / Menu Item</h3>
              <button type="button" className="mx" onClick={() => setNewDishOpen(false)}>
                <PosIcon name="x" size={18} />
              </button>
            </div>
            <form onSubmit={handleCreateDish}>
              <div className="mbd fl">
                <label style={{ marginTop: 0 }}>Dish Name</label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="e.g. Paneer Butter Masala"
                  value={newDishName}
                  onChange={(e) => setNewDishName(e.target.value)}
                />
                <label>Category</label>
                <input
                  type="text"
                  value={newDishCat}
                  onChange={(e) => setNewDishCat(e.target.value)}
                />
                <label>Selling Price (₹)</label>
                <input
                  type="number"
                  step="any"
                  required
                  value={newDishPrice}
                  onChange={(e) => setNewDishPrice(e.target.value)}
                />
              </div>
              <div className="mf">
                <button type="button" className="btn o" onClick={() => setNewDishOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn">
                  Create &amp; Map Ingredients
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
