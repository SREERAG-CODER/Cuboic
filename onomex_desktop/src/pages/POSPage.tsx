import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { apiClient } from '../api/apiClient'
import { useAuth } from '../contexts/AuthContext'
import { printKOT, type Order as PrintableOrder } from '../utils/printKOT'
import { getErrorMessage } from '../utils/errors'
import { PosIcon } from '../components/PosIcons'

interface Category {
  id: string
  name: string
  emoji?: string
}

interface MenuItem {
  id: string
  name: string
  price: number
  isAvailable?: boolean
  is_available?: boolean
  categoryId?: string
  category?: { id: string; name: string }
  emoji?: string
}

interface RestaurantTable {
  id: string
  tableNumber?: number | string
  table_number?: number | string
  is_active?: boolean
  capacity?: number
  status?: string
}

function getTableLabel(t?: RestaurantTable | null): string {
  if (!t) return ''
  return String(t.table_number ?? t.tableNumber ?? '')
}

interface CartItem {
  itemId: string
  name: string
  price: number
  quantity: number
  emoji: string
}

type OrderMode = 'DineIn' | 'Takeaway' | 'Delivery'
type PayMethod = 'Cash' | 'Card' | 'UPI'

function guessDishEmoji(name: string): string {
  const n = name.toLowerCase()
  if (n.includes('pizza')) return '🍕'
  if (n.includes('burger')) return '🍔'
  if (n.includes('biryani') || n.includes('rice')) return '🍚'
  if (n.includes('chai') || n.includes('tea')) return '☕'
  if (n.includes('coffee') || n.includes('espresso') || n.includes('latte')) return '☕'
  if (n.includes('juice') || n.includes('shake') || n.includes('lassi') || n.includes('cola')) return '🥤'
  if (n.includes('noodle') || n.includes('pasta')) return '🍜'
  if (n.includes('paneer') || n.includes('curry') || n.includes('masala')) return '🍲'
  if (n.includes('naan') || n.includes('roti')) return '🫓'
  if (n.includes('ice') || n.includes('cake') || n.includes('gulab') || n.includes('dessert')) return '🍰'
  if (n.includes('fries') || n.includes('samosa') || n.includes('tikka')) return '🥟'
  return '🍽️'
}

export default function POSPage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const catsScrollRef = useRef<HTMLDivElement>(null)

  const [menu, setMenu] = useState<MenuItem[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [tables, setTables] = useState<RestaurantTable[]>([])
  const [loading, setLoading] = useState(true)

  const [orderType, setOrderType] = useState<OrderMode>('DineIn')
  const [selectedTableId, setSelectedTableId] = useState<string>('')
  const [activeCat, setActiveCat] = useState<string>('ALL')
  const [search, setSearch] = useState('')
  const [cart, setCart] = useState<CartItem[]>([])
  const [payMethod, setPayMethod] = useState<PayMethod>('Cash')
  const [submitting, setSubmitting] = useState(false)

  const [autoPrint, setAutoPrint] = useState(() => localStorage.getItem('onomex_auto_print_enabled') !== 'false')
  const [printers, setPrinters] = useState<string[]>([])
  const [selectedPrinter, setSelectedPrinter] = useState(() => localStorage.getItem('onomex_kot_printer') || '')

  const [billOpen, setBillOpen] = useState(false)
  const [tableSheetOpen, setTableSheetOpen] = useState(false)

  useEffect(() => {
    const loadPosData = async () => {
      setLoading(true)
      try {
        const rId = user?.restaurantId
        const [menuRes, catRes, tblRes] = await Promise.allSettled([
          apiClient.get('/menu/admin'),
          apiClient.get('/categories'),
          rId ? apiClient.get(`/restaurants/${rId}/tables`) : Promise.resolve({ data: [] }),
        ])
        if (menuRes.status === 'fulfilled') setMenu(menuRes.value.data || [])
        if (catRes.status === 'fulfilled') setCategories(catRes.value.data || [])
        if (tblRes.status === 'fulfilled') {
          const tblList: RestaurantTable[] = (tblRes.value.data || []).filter((t: RestaurantTable) => t.is_active ?? true)
          setTables(tblList)
          const paramTableId = searchParams.get('tableId')
          if (paramTableId && tblList.some((t) => t.id === paramTableId)) {
            setSelectedTableId(paramTableId)
          } else if (tblList.length > 0 && !selectedTableId) {
            setSelectedTableId(tblList[0].id)
          }
        }
      } catch (err) {
        console.error('POS load error:', err)
        toast.error('Failed to load POS catalog')
      } finally {
        setLoading(false)
      }
    }

    loadPosData()

    if (window.ipcRenderer?.invoke) {
      window.ipcRenderer
        .invoke<{ name?: string }[]>('print:get-printers')
        .then((list) => {
          const names = (list || []).map((p) => p.name || String(p)).filter(Boolean)
          setPrinters(names)
          if (!selectedPrinter && names.length > 0) setSelectedPrinter(names[0])
        })
        .catch(() => {})
    }
  }, [user?.restaurantId])

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    return menu.filter((item) => {
      if ((item.isAvailable ?? item.is_available) === false) return false
      const itemCatId = item.categoryId || item.category?.id || 'uncategorized'
      if (activeCat !== 'ALL' && itemCatId !== activeCat) return false
      if (q && !item.name.toLowerCase().includes(q)) return false
      return true
    })
  }, [menu, activeCat, search])

  const groupedSections = useMemo(() => {
    const catMap = new Map<string, string>()
    categories.forEach((c) => catMap.set(c.id, c.name))
    const buckets = new Map<string, { title: string; items: MenuItem[] }>()

    filteredItems.forEach((item) => {
      const cid = item.categoryId || item.category?.id || 'other'
      const cname = item.category?.name || catMap.get(cid) || 'Menu Items'
      if (!buckets.has(cid)) buckets.set(cid, { title: cname, items: [] })
      buckets.get(cid)!.items.push(item)
    })

    return Array.from(buckets.entries())
  }, [filteredItems, categories])

  const cartMap = useMemo(() => {
    const m = new Map<string, number>()
    cart.forEach((c) => m.set(c.itemId, c.quantity))
    return m
  }, [cart])

  const addToCart = (item: MenuItem) => {
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.itemId === item.id)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 }
        return next
      }
      return [
        ...prev,
        {
          itemId: item.id,
          name: item.name,
          price: Number(item.price || 0),
          quantity: 1,
          emoji: item.emoji || guessDishEmoji(item.name),
        },
      ]
    })
  }

  const updateQty = (itemId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.itemId === itemId ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0)
    )
  }

  const removeItem = (itemId: string) => {
    setCart((prev) => prev.filter((c) => c.itemId !== itemId))
  }

  const totalItems = cart.reduce((s, c) => s + c.quantity, 0)
  const subtotal = cart.reduce((s, c) => s + c.price * c.quantity, 0)

  const activeTable = tables.find((t) => t.id === selectedTableId)

  const handleCheckout = async () => {
    if (cart.length === 0) return
    if (orderType === 'DineIn' && !selectedTableId) {
      toast.error('Please select a table for Dine-In')
      return
    }
    setSubmitting(true)
    try {
      let resolvedTableId = selectedTableId
      if (orderType !== 'DineIn') {
        const takeawayTable = tables.find((t) =>
          /takeaway|delivery/i.test(getTableLabel(t))
        )
        resolvedTableId = takeawayTable?.id ?? tables[0]?.id ?? ''
      }

      const payload = {
        restaurantId: user?.restaurantId,
        ...(user?.outletId ? { outletId: user.outletId } : {}),
        tableId: resolvedTableId,
        customerSessionId: `pos-${Date.now()}`,
        orderType,
        items: cart.map((c) => ({ itemId: c.itemId, quantity: c.quantity })),
        paymentStatus: 'Paid',
      }

      const res = await apiClient.post('/orders', payload)
      const created = res.data || {}

      if (autoPrint && selectedPrinter) {
        const printableOrder: PrintableOrder = {
          id: created.id || `POS-${Date.now().toString().slice(-4)}`,
          createdAt: created.createdAt || new Date().toISOString(),
          orderType,
          subtotal,
          tax: 0,
          total: subtotal,
          status: 'Pending',
          table: activeTable
            ? { id: activeTable.id, table_number: getTableLabel(activeTable) }
            : null,
          items: cart.map((c) => ({
            name: c.name,
            quantity: c.quantity,
            unitPrice: c.price,
          })),
        }
        try {
          const paperWidth = (localStorage.getItem('onomex_paper_width') || '80mm') as '80mm' | '58mm'
          await printKOT(printableOrder, selectedPrinter, { paperWidth })
        } catch (printErr) {
          console.error('KOT print error:', printErr)
        }
      }

      toast.success('Order placed & KOT sent')
      setCart([])
      setBillOpen(false)
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Failed to place order'))
    } finally {
      setSubmitting(false)
    }
  }

  const scrollCats = (delta: number) => {
    catsScrollRef.current?.scrollBy({ left: delta, behavior: 'smooth' })
  }

  return (
    <div className="posw">
      {/* Main POS Menu Side */}
      <div className="pm">
        {/* Mobile / Touch Table Selector Bar */}
        {orderType === 'DineIn' && (
          <button
            type="button"
            className={`tbar ${selectedTableId ? 'set' : ''}`}
            onClick={() => setTableSheetOpen(true)}
          >
            <span className="tl2">
              <PosIcon name="dine" size={20} />
              <div>
                <small>Selected Table</small>
                <b>{activeTable ? `Table ${getTableLabel(activeTable)}` : 'Tap to choose table'}</b>
              </div>
            </span>
            <PosIcon name="chev" size={18} />
          </button>
        )}

        {/* Toolbar */}
        <div className="ptb">
          <button
            type="button"
            className={`btn o ${autoPrint ? 'on' : ''}`}
            onClick={() => {
              const next = !autoPrint
              setAutoPrint(next)
              localStorage.setItem('onomex_auto_print_enabled', String(next))
            }}
          >
            <PosIcon name="print" size={16} />
            <span>Auto Print: {autoPrint ? 'ON' : 'OFF'}</span>
          </button>

          <select
            value={selectedPrinter}
            onChange={(e) => {
              setSelectedPrinter(e.target.value)
              localStorage.setItem('onomex_kot_printer', e.target.value)
            }}
            aria-label="KOT Printer"
          >
            <option value="">Default KOT Printer</option>
            {printers.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <div className="srch">
            <PosIcon name="search" size={16} />
            <input
              type="text"
              placeholder="Search dishes..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {/* Body: Mode Rail + Category Tabs + Dish Grid */}
        <div className="pbody">
          <div className="vn" aria-label="Order Mode">
            <button
              type="button"
              className={orderType === 'DineIn' ? 'on' : ''}
              onClick={() => setOrderType('DineIn')}
            >
              <PosIcon name="dine" size={20} />
              <span>Dine-in</span>
            </button>
            <button
              type="button"
              className={orderType === 'Takeaway' ? 'on' : ''}
              onClick={() => setOrderType('Takeaway')}
            >
              <PosIcon name="bag" size={20} />
              <span>Takeaway</span>
            </button>
            <button
              type="button"
              className={orderType === 'Delivery' ? 'on' : ''}
              onClick={() => setOrderType('Delivery')}
            >
              <PosIcon name="truck" size={20} />
              <span>Delivery</span>
            </button>
            <button
              type="button"
              className="eb"
              onClick={() => navigate('/recipes')}
              title="Edit Menu & Recipes"
            >
              <PosIcon name="edit" size={20} />
              <span>Edit Menu</span>
            </button>
          </div>

          <div className="pc">
            {/* Scrollable Category Tabs */}
            <div className="ct">
              <button type="button" onClick={() => scrollCats(-180)} aria-label="Scroll left">
                «
              </button>
              <div ref={catsScrollRef}>
                <button
                  type="button"
                  className={activeCat === 'ALL' ? 'on' : ''}
                  onClick={() => setActiveCat('ALL')}
                >
                  All Items ({menu.filter((m) => (m.isAvailable ?? m.is_available) !== false).length})
                </button>
                {categories.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={activeCat === c.id ? 'on' : ''}
                    onClick={() => setActiveCat(c.id)}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => scrollCats(180)} aria-label="Scroll right">
                »
              </button>
            </div>

            {/* Menu Grid */}
            <div className="ps">
              {loading ? (
                <div className="empty">Loading menu items...</div>
              ) : groupedSections.length === 0 ? (
                <div className="empty">No matching menu items found.</div>
              ) : (
                groupedSections.map(([cid, section]) => (
                  <div key={cid}>
                    <div className="sh2">
                      <h3>{section.title}</h3>
                      <small>{section.items.length} items</small>
                    </div>
                    <div className="ig">
                      {section.items.map((item) => {
                        const qty = cartMap.get(item.id) || 0
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={`it ${qty > 0 ? 'sel' : ''}`}
                            onClick={() => addToCart(item)}
                          >
                            <div style={{ fontSize: 26 }}>{item.emoji || guessDishEmoji(item.name)}</div>
                            <b>{item.name}</b>
                            <span className="pr">₹{Number(item.price || 0).toFixed(0)}</span>
                            {qty > 0 && <small>{qty} added</small>}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Right Current Bill Panel */}
      <aside className={`bill ${billOpen ? 'open' : ''}`}>
        <div className="bh">
          <div>
            <h3 style={{ margin: 0 }}>Current Bill</h3>
            <small style={{ color: 'var(--mu)' }}>
              {totalItems} item{totalItems === 1 ? '' : 's'} · {orderType}
            </small>
          </div>
          {orderType === 'DineIn' && (
            <select
              value={selectedTableId}
              onChange={(e) => setSelectedTableId(e.target.value)}
              aria-label="Select Table"
            >
              <option value="">Pick Table</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  Table {getTableLabel(t)} {t.status === 'Occupied' ? '(Busy)' : ''}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="bx"
            onClick={() => setBillOpen(false)}
            aria-label="Close bill"
          >
            <PosIcon name="x" size={18} />
          </button>
        </div>

        <div className="bb">
          {cart.length === 0 ? (
            <div className="empty" style={{ marginTop: 20 }}>
              Tap dishes on the left to add items to the bill.
            </div>
          ) : (
            cart.map((c) => (
              <div key={c.itemId} className="ci">
                <div className="em">{c.emoji}</div>
                <div>
                  <b>{c.name}</b>
                  <span style={{ color: 'var(--bl)', fontWeight: 600 }}>
                    ₹{(c.price * c.quantity).toFixed(0)}
                  </span>
                </div>
                <div className="rt">
                  <button
                    type="button"
                    className="x"
                    onClick={() => removeItem(c.itemId)}
                    title="Remove item"
                  >
                    <PosIcon name="trash" size={16} />
                  </button>
                  <div className="qty">
                    <button type="button" onClick={() => updateQty(c.itemId, -1)}>
                      -
                    </button>
                    <span>{c.quantity}</span>
                    <button type="button" onClick={() => updateQty(c.itemId, 1)}>
                      +
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="bf">
          <div className="pyh">Select Payment</div>
          <div className="pays2">
            <button
              type="button"
              className={payMethod === 'Cash' ? 'on' : ''}
              onClick={() => setPayMethod('Cash')}
            >
              <PosIcon name="cash" size={20} />
              <span>
                Cash
                <em className="pw">Instant</em>
              </span>
            </button>
            <button
              type="button"
              className={payMethod === 'Card' ? 'on' : ''}
              onClick={() => setPayMethod('Card')}
            >
              <PosIcon name="card" size={20} />
              <span>
                Card
                <em className="pw">POS Swipe</em>
              </span>
            </button>
            <button
              type="button"
              className={payMethod === 'UPI' ? 'on' : ''}
              onClick={() => setPayMethod('UPI')}
            >
              <PosIcon name="upi" size={20} />
              <span>
                UPI
                <em className="pw">QR / Scan</em>
              </span>
            </button>
          </div>

          <div className="tot">
            <span>Total</span>
            <span>₹{subtotal.toFixed(0)}</span>
          </div>

          <button
            type="button"
            className="btn kb"
            disabled={submitting || cart.length === 0}
            onClick={handleCheckout}
          >
            {submitting ? 'Processing KOT...' : 'Process & Print KOT'}
          </button>
        </div>
      </aside>

      {/* Mobile Drawer Backdrop + Bill Floating Trigger */}
      <div className="bk" onClick={() => setBillOpen(false)} />
      <button type="button" className="cb" onClick={() => setBillOpen(true)}>
        <span>
          {totalItems} item{totalItems === 1 ? '' : 's'} · ₹{subtotal.toFixed(0)}
        </span>
        <span>View Bill →</span>
      </button>

      {/* Touch Table Selector Modal Sheet */}
      {tableSheetOpen && (
        <>
          <div className="tkbk" onClick={() => setTableSheetOpen(false)} />
          <div className="tks" role="dialog" aria-label="Choose Table">
            <div className="tkh">
              <h3 style={{ margin: 0 }}>Select Table</h3>
              <button
                type="button"
                className="mx"
                onClick={() => setTableSheetOpen(false)}
                aria-label="Close"
              >
                <PosIcon name="x" size={18} />
              </button>
            </div>
            <div className="tkg">
              {tables.map((t) => {
                const isSel = t.id === selectedTableId
                const isOcc = t.status === 'Occupied'
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`tk ${isSel ? 'sel' : isOcc ? 'occ' : ''}`}
                    onClick={() => {
                      setSelectedTableId(t.id)
                      setTableSheetOpen(false)
                    }}
                  >
                    <b>{getTableLabel(t)}</b>
                    <small>{isSel ? 'Selected' : isOcc ? 'Occupied' : 'Free'}</small>
                  </button>
                )
              })}
            </div>
            <div className="tkl">
              <span>
                <i className="d" /> Free Table
              </span>
              <span>
                <i className="d o" /> Occupied
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
