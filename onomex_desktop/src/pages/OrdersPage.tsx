import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { io } from 'socket.io-client'
import { apiClient, SOCKET_BASE } from '../api/apiClient'
import { useAuth } from '../contexts/AuthContext'
import { useMutationQueue } from '../hooks/useMutationQueue'
import { useBarcodeScanner } from '../hooks/useBarcodeScanner'
import { detectOrderFromBarcode } from '../utils/orderDetector'
import { playScanBeep } from '../utils/scanFeedback'
import { printKOT, type Order as PrintableOrder } from '../utils/printKOT'
import { printReceipt } from '../utils/printReceipt'
import { getErrorMessage } from '../utils/errors'
import { PosIcon } from '../components/PosIcons'

interface RawOrderItem {
  id?: string
  name?: string
  quantity: number
  unitPrice?: number
  price?: number
  menuItem?: { name?: string; price?: number }
}

interface RawOrder {
  id: string
  tableId?: string
  table?: { id: string; table_number?: string; tableNumber?: string | number } | null
  customer?: { name: string; phone: string } | null
  orderType: string
  items?: RawOrderItem[]
  notes?: string
  subtotal?: number
  tax?: number
  total?: number
  totalAmount?: number
  status: string
  version?: number
  payment?: { status: string; method: string } | null
  paymentStatus?: string
  paymentMethod?: string
  createdAt: string
}

interface TableItem {
  id: string
  tableNumber?: number | string
  table_number?: string
  capacity?: number
  status?: string
}

type ViewTab = 'floor' | 'all'
type FloorFilter = 'all' | 'free' | 'occupied' | 'pending' | 'ready'

const NEXT_STATUS: Record<string, string> = {
  Pending: 'Preparing',
  Preparing: 'Ready',
  Ready: 'Served',
  Served: 'Completed',
}

function toPrintable(order: RawOrder): PrintableOrder {
  const items = (order.items || []).map((i) => ({
    name: i.name || i.menuItem?.name || 'Item',
    quantity: Number(i.quantity || 1),
    unitPrice: Number(i.unitPrice ?? i.price ?? i.menuItem?.price ?? 0),
  }))
  const total = Number(order.total ?? order.totalAmount ?? 0)
  return {
    id: order.id,
    tableId: order.tableId,
    table: order.table
      ? {
          id: order.table.id,
          table_number: String(order.table.table_number ?? order.table.tableNumber ?? ''),
        }
      : null,
    customer: order.customer || null,
    orderType: order.orderType || 'DineIn',
    items,
    notes: order.notes,
    subtotal: Number(order.subtotal ?? total),
    tax: Number(order.tax ?? 0),
    total,
    status: order.status,
    payment: order.payment || {
      status: order.paymentStatus || 'Pending',
      method: order.paymentMethod || 'Cash',
    },
    createdAt: order.createdAt,
  }
}

function pillClass(status: string): string {
  if (status === 'Ready' || status === 'Completed' || status === 'Served') return 'pl'
  if (status === 'Pending') return 'pl o'
  if (status === 'Cancelled') return 'pl r'
  return 'pl b'
}

export default function OrdersPage() {
  const { user } = useAuth()
  const navigate = useNavigate()

  const [orders, setOrders] = useState<RawOrder[]>([])
  const [tables, setTables] = useState<TableItem[]>([])
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<ViewTab>('floor')
  const [floorFilter, setFloorFilter] = useState<FloorFilter>('all')
  const [search, setSearch] = useState('')
  const [sortField, setSortField] = useState<'createdAt' | 'total' | 'status'>('createdAt')
  const [sortAsc, setSortAsc] = useState(false)
  const [page, setPage] = useState(1)
  const pageSize = 10

  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [inspectOrder, setInspectOrder] = useState<RawOrder | null>(null)
  const [scanModalOpen, setScanModalOpen] = useState(false)
  const [manualCode, setManualCode] = useState('')

  const [autoPrint, setAutoPrint] = useState(() => localStorage.getItem('onomex_auto_print_enabled') !== 'false')
  const [printers, setPrinters] = useState<string[]>([])
  const [selectedPrinter, setSelectedPrinter] = useState(
    () => localStorage.getItem('onomex_receipt_printer') || localStorage.getItem('onomex_kot_printer') || ''
  )

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const rId = user?.restaurantId
      const oId = user?.outletId
      const [ordRes, tblRes] = await Promise.allSettled([
        apiClient.get('/orders', { params: { restaurantId: rId, outletId: oId } }),
        rId ? apiClient.get(`/restaurants/${rId}/tables`) : Promise.resolve({ data: [] }),
      ])
      if (ordRes.status === 'fulfilled') setOrders(ordRes.value.data || [])
      if (tblRes.status === 'fulfilled') setTables(tblRes.value.data || [])
    } catch (err) {
      console.error('Failed to load orders', err)
      toast.error('Failed to fetch orders')
    } finally {
      setLoading(false)
    }
  }, [user?.restaurantId, user?.outletId])

  const { enqueue, drain, isOnline, queue } = useMutationQueue(loadData)

  useEffect(() => {
    loadData()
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
  }, [loadData])

  useEffect(() => {
    const rId = user?.restaurantId
    if (!rId) return
    const token = localStorage.getItem('onomex_token') || localStorage.getItem('token')
    const socket = io(SOCKET_BASE, { auth: { token }, transports: ['websocket', 'polling'] })
    const upsert = (ord: RawOrder) => {
      setOrders((prev) => {
        const exists = prev.some((o) => o.id === ord.id)
        return exists ? prev.map((o) => (o.id === ord.id ? ord : o)) : [ord, ...prev]
      })
    }
    socket.on(`order:new:${rId}`, upsert)
    socket.on(`order:updated:${rId}`, upsert)
    return () => {
      socket.off(`order:new:${rId}`, upsert)
      socket.off(`order:updated:${rId}`, upsert)
      socket.disconnect()
    }
  }, [user?.restaurantId])

  useEffect(() => {
    if (isOnline && queue.length > 0) {
      drain(loadData)
    }
  }, [isOnline, queue.length, drain, loadData])

  const handleBarcodeScan = useCallback(
    async (code: string) => {
      const printableList = orders.map(toPrintable)
      const result = await detectOrderFromBarcode(code, printableList, user?.restaurantId)
      if (result.found && result.order) {
        playScanBeep(true)
        const fullMatch = orders.find((o) => o.id === result.order!.id) || (result.order as unknown as RawOrder)
        setInspectOrder(fullMatch)
        toast.success(`Matched Order #${fullMatch.id.slice(-8).toUpperCase()}`)
      } else {
        playScanBeep(false)
        toast.error(`No order found for barcode "${code}"`)
      }
    },
    [orders, user?.restaurantId]
  )

  useBarcodeScanner({
    onScan: handleBarcodeScan,
    enabled: !scanModalOpen,
  })

  const advanceStatus = async (order: RawOrder, nextStatus?: string) => {
    const target = nextStatus || NEXT_STATUS[order.status]
    if (!target) return

    if (!isOnline) {
      enqueue('UPDATE_STATUS', { orderId: order.id, status: target }, order.version)
      setOrders((prev) => prev.map((o) => (o.id === order.id ? { ...o, status: target } : o)))
      if (inspectOrder?.id === order.id) setInspectOrder({ ...order, status: target })
      return
    }

    try {
      await apiClient.patch(`/orders/${order.id}/status`, { status: target, version: order.version })
      toast.success(`Order moved to ${target}`)
      setOrders((prev) => prev.map((o) => (o.id === order.id ? { ...o, status: target } : o)))
      if (inspectOrder?.id === order.id) setInspectOrder({ ...order, status: target })
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Status update failed'))
    }
  }

  const settleTable = async (order: RawOrder) => {
    if (!user?.restaurantId) return
    try {
      await apiClient.patch(
        '/orders/mark-paid-bulk',
        { orderIds: [order.id] },
        { params: { restaurantId: user.restaurantId } }
      )
      await advanceStatus(order, 'Completed')
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Failed to settle order'))
    }
  }

  const handleBulkPay = async () => {
    if (selectedIds.length === 0 || !user?.restaurantId) return
    if (!isOnline) {
      enqueue('MARK_PAID_BULK', { orderIds: selectedIds, restaurantId: user.restaurantId })
      setSelectedIds([])
      return
    }
    try {
      await apiClient.patch(
        '/orders/mark-paid-bulk',
        { orderIds: selectedIds },
        { params: { restaurantId: user.restaurantId } }
      )
      toast.success(`Marked ${selectedIds.length} orders paid`)
      setSelectedIds([])
      loadData()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Bulk payment failed'))
    }
  }

  const doPrintKOT = async (order: RawOrder) => {
    if (!selectedPrinter) {
      toast.error('Please select a printer first')
      return
    }
    try {
      const pw = (localStorage.getItem('onomex_paper_width') as '80mm' | '58mm') || '80mm'
      await printKOT(toPrintable(order), selectedPrinter, { paperWidth: pw })
      toast.success('KOT printed')
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Print KOT failed'))
    }
  }

  const doPrintReceipt = async (order: RawOrder) => {
    if (!selectedPrinter) {
      toast.error('Please select a printer first')
      return
    }
    try {
      const pw = (localStorage.getItem('onomex_paper_width') as '80mm' | '58mm') || '80mm'
      await printReceipt(toPrintable(order), selectedPrinter, { paperWidth: pw })
      toast.success('Receipt printed')
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Print receipt failed'))
    }
  }

  // Active order mapped by tableId for floor plan
  const tableCards = useMemo(() => {
    const activeStatuses = new Set(['Pending', 'Preparing', 'Ready', 'Served', 'Assigned', 'InTransit'])
    return tables.map((t) => {
      const activeOrder = orders.find(
        (o) => (o.tableId === t.id || o.table?.id === t.id) && activeStatuses.has(o.status)
      )
      let cls = 'fr'
      if (activeOrder) {
        if (activeOrder.status === 'Ready') cls = 'rd'
        else if (activeOrder.status === 'Pending') cls = 'pd'
        else cls = 'pp'
      }
      return { table: t, activeOrder, cls }
    })
  }, [tables, orders])

  const filteredTables = useMemo(() => {
    const q = search.trim().toLowerCase()
    return tableCards.filter(({ table, activeOrder, cls }) => {
      if (floorFilter === 'free' && cls !== 'fr') return false
      if (floorFilter === 'occupied' && cls === 'fr') return false
      if (floorFilter === 'pending' && cls !== 'pd') return false
      if (floorFilter === 'ready' && cls !== 'rd') return false
      if (q) {
        const tLabel = `table ${table.table_number ?? table.tableNumber ?? ''}`.toLowerCase()
        const oId = (activeOrder?.id || '').toLowerCase()
        if (!tLabel.includes(q) && !oId.includes(q)) return false
      }
      return true
    })
  }, [tableCards, floorFilter, search])

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = orders.filter((o) => {
      if (!q) return true
      const id = o.id.toLowerCase()
      const cust = (o.customer?.name || o.customer?.phone || '').toLowerCase()
      const tbl = String(o.table?.table_number ?? o.table?.tableNumber ?? '').toLowerCase()
      return id.includes(q) || cust.includes(q) || tbl.includes(q) || o.status.toLowerCase().includes(q)
    })

    return [...list].sort((a, b) => {
      let cmp = 0
      if (sortField === 'total') {
        cmp = Number(a.total ?? a.totalAmount ?? 0) - Number(b.total ?? b.totalAmount ?? 0)
      } else if (sortField === 'status') {
        cmp = a.status.localeCompare(b.status)
      } else {
        cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      }
      return sortAsc ? cmp : -cmp
    })
  }, [orders, search, sortField, sortAsc])

  const totalPages = Math.max(1, Math.ceil(filteredOrders.length / pageSize))
  const pagedOrders = filteredOrders.slice((page - 1) * pageSize, page * pageSize)

  const toggleSort = (field: 'createdAt' | 'total' | 'status') => {
    if (sortField === field) setSortAsc((a) => !a)
    else {
      setSortField(field)
      setSortAsc(false)
    }
  }

  return (
    <div className="pm">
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
          onChange={(e) => setSelectedPrinter(e.target.value)}
          aria-label="Printer"
        >
          <option value="">Select Printer</option>
          {printers.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>

        {(!isOnline || queue.length > 0) && (
          <span className="pl o">
            {!isOnline ? 'Offline' : 'Syncing'} ({queue.length})
          </span>
        )}

        <div className="srch">
          <PosIcon name="search" size={16} />
          <input
            type="text"
            placeholder="Search table, order # or barcode..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
          />
        </div>

        <button type="button" className="btn o" onClick={() => setScanModalOpen(true)}>
          <PosIcon name="upi" size={16} />
          <span>Scan</span>
        </button>

        <button type="button" className="btn" onClick={loadData}>
          Refresh ⟳
        </button>
      </div>

      {/* Main Content Body */}
      <div className="pbody">
        <div className="vn" aria-label="Order Views">
          <button
            type="button"
            className={view === 'floor' ? 'on' : ''}
            onClick={() => setView('floor')}
          >
            <PosIcon name="floor" size={20} />
            <span>Floor Plan</span>
          </button>
          <button
            type="button"
            className={view === 'all' ? 'on' : ''}
            onClick={() => setView('all')}
          >
            <PosIcon name="all" size={20} />
            <span>All Orders</span>
          </button>
        </div>

        <div className="oc">
          {view === 'floor' ? (
            <>
              <div className="otop">
                <div>
                  <h3 style={{ margin: 0 }}>Tables Floor Plan</h3>
                  <small style={{ color: 'var(--mu)' }}>
                    {tables.length} tables · {tableCards.filter((t) => t.cls !== 'fr').length} occupied
                  </small>
                </div>
                <div className="fc">
                  <button
                    type="button"
                    className={floorFilter === 'all' ? 'all' : ''}
                    onClick={() => setFloorFilter('all')}
                  >
                    Show All
                  </button>
                  <button
                    type="button"
                    className={floorFilter === 'free' ? 'on' : ''}
                    onClick={() => setFloorFilter('free')}
                  >
                    Free Table
                  </button>
                  <button
                    type="button"
                    className={floorFilter === 'occupied' ? 'on' : ''}
                    onClick={() => setFloorFilter('occupied')}
                  >
                    Occupied
                  </button>
                  <button
                    type="button"
                    className={floorFilter === 'pending' ? 'on' : ''}
                    onClick={() => setFloorFilter('pending')}
                  >
                    Pending Order
                  </button>
                  <button
                    type="button"
                    className={floorFilter === 'ready' ? 'on' : ''}
                    onClick={() => setFloorFilter('ready')}
                  >
                    Order Ready
                  </button>
                </div>
              </div>

              <div className="sec">
                <h3>Dining Floor</h3>
                <small>{loading ? 'Loading tables...' : `${filteredTables.length} shown`}</small>
              </div>

              {filteredTables.length === 0 ? (
                <div className="empty">No tables match the selected filter.</div>
              ) : (
                <div className="tg">
                  {filteredTables.map(({ table, activeOrder, cls }) => {
                    const num = table.table_number ?? table.tableNumber ?? '?'
                    return (
                      <div
                        key={table.id}
                        className={`t ${cls}`}
                        onClick={() =>
                          activeOrder
                            ? setInspectOrder(activeOrder)
                            : navigate(`/pos?tableId=${table.id}`)
                        }
                      >
                        <b>Table {num}</b>
                        <span>
                          {activeOrder
                            ? `#${activeOrder.id.slice(-6).toUpperCase()} · ${activeOrder.status}`
                            : 'Available'}
                        </span>
                        <small>
                          {activeOrder
                            ? `₹${Math.round(Number(activeOrder.total ?? activeOrder.totalAmount ?? 0))}`
                            : `${table.capacity || 4} seats`}
                        </small>
                        <div className="ta" onClick={(e) => e.stopPropagation()}>
                          {activeOrder ? (
                            <>
                              <button
                                type="button"
                                title="Print KOT"
                                onClick={() => doPrintKOT(activeOrder)}
                              >
                                <PosIcon name="print" size={14} />
                              </button>
                              <button
                                type="button"
                                title="Inspect Order"
                                onClick={() => setInspectOrder(activeOrder)}
                              >
                                <PosIcon name="eye" size={14} />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              title="New Order"
                              onClick={() => navigate(`/pos?tableId=${table.id}`)}
                            >
                              <PosIcon name="plus" size={14} />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="bar">
                <h3>
                  All Orders <small>{filteredOrders.length} orders</small>
                </h3>
                {selectedIds.length > 0 && (
                  <button type="button" className="btn" onClick={handleBulkPay}>
                    Mark {selectedIds.length} Paid
                  </button>
                )}
              </div>

              <div className="scr">
                <table>
                  <thead>
                    <tr>
                      <th className="ck">
                        <input
                          type="checkbox"
                          checked={
                            pagedOrders.length > 0 &&
                            pagedOrders.every((o) => selectedIds.includes(o.id))
                          }
                          onChange={(e) =>
                            setSelectedIds(e.target.checked ? pagedOrders.map((o) => o.id) : [])
                          }
                        />
                      </th>
                      <th>Order #</th>
                      <th>Table / Type</th>
                      <th>Items</th>
                      <th className="so" onClick={() => toggleSort('total')}>
                        Total {sortField === 'total' ? (sortAsc ? '↑' : '↓') : ''}
                      </th>
                      <th className="so" onClick={() => toggleSort('status')}>
                        Status {sortField === 'status' ? (sortAsc ? '↑' : '↓') : ''}
                      </th>
                      <th className="so" onClick={() => toggleSort('createdAt')}>
                        Time {sortField === 'createdAt' ? (sortAsc ? '↑' : '↓') : ''}
                      </th>
                      <th className="ra">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedOrders.length === 0 ? (
                      <tr>
                        <td colSpan={8}>
                          <div className="empty">No orders match your search.</div>
                        </td>
                      </tr>
                    ) : (
                      pagedOrders.map((o) => {
                        const checked = selectedIds.includes(o.id)
                        const total = Math.round(Number(o.total ?? o.totalAmount ?? 0))
                        const tNum = o.table?.table_number ?? o.table?.tableNumber
                        return (
                          <tr key={o.id}>
                            <td className="ck">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSelectedIds((prev) =>
                                    e.target.checked
                                      ? [...prev, o.id]
                                      : prev.filter((id) => id !== o.id)
                                  )
                                }
                              />
                            </td>
                            <td className="c1" data-l="Order">
                              <b>#{o.id.slice(-8).toUpperCase()}</b>
                            </td>
                            <td data-l="Table">{tNum ? `Table ${tNum}` : o.orderType}</td>
                            <td data-l="Items">{(o.items || []).length} items</td>
                            <td data-l="Total">
                              <b>₹{total.toLocaleString('en-IN')}</b>
                            </td>
                            <td data-l="Status">
                              <span className={pillClass(o.status)}>{o.status}</span>
                            </td>
                            <td data-l="Time" style={{ color: 'var(--mu)' }}>
                              {new Date(o.createdAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </td>
                            <td className="ra" data-l="Actions">
                              {NEXT_STATUS[o.status] && (
                                <button
                                  type="button"
                                  className="ib2"
                                  title={`Move to ${NEXT_STATUS[o.status]}`}
                                  onClick={() => advanceStatus(o)}
                                >
                                  <PosIcon name="check" size={16} />
                                </button>
                              )}
                              <button
                                type="button"
                                className="ib2"
                                title="Print KOT"
                                onClick={() => doPrintKOT(o)}
                              >
                                <PosIcon name="print" size={16} />
                              </button>
                              <button
                                type="button"
                                className="ib2"
                                title="View Details"
                                onClick={() => setInspectOrder(o)}
                              >
                                <PosIcon name="eye" size={16} />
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
            </>
          )}
        </div>
      </div>

      {/* Order Inspector Modal */}
      {inspectOrder && (
        <div className="mb2" onClick={() => setInspectOrder(null)}>
          <div className="md" onClick={(e) => e.stopPropagation()}>
            <div className="mh">
              <div>
                <h3 style={{ margin: 0 }}>Order #{inspectOrder.id.slice(-8).toUpperCase()}</h3>
                <small style={{ color: 'var(--mu)' }}>
                  {inspectOrder.table?.table_number || inspectOrder.table?.tableNumber
                    ? `Table ${inspectOrder.table.table_number ?? inspectOrder.table.tableNumber}`
                    : inspectOrder.orderType}{' '}
                  · {new Date(inspectOrder.createdAt).toLocaleString()}
                </small>
              </div>
              <button type="button" className="mx" onClick={() => setInspectOrder(null)}>
                <PosIcon name="x" size={18} />
              </button>
            </div>
            <div className="mbd">
              <div className="bar" style={{ marginBottom: 12 }}>
                <span className={pillClass(inspectOrder.status)}>{inspectOrder.status}</span>
                <b>
                  Total: ₹
                  {Math.round(
                    Number(inspectOrder.total ?? inspectOrder.totalAmount ?? 0)
                  ).toLocaleString('en-IN')}
                </b>
              </div>

              {(inspectOrder.items || []).map((item, idx) => (
                <div key={idx} className="li">
                  <div>
                    <b>
                      {item.quantity} × {item.name || item.menuItem?.name || 'Item'}
                    </b>
                  </div>
                  <b>
                    ₹
                    {Math.round(
                      Number(item.unitPrice ?? item.price ?? item.menuItem?.price ?? 0) *
                        Number(item.quantity || 1)
                    )}
                  </b>
                </div>
              ))}
            </div>
            <div className="mf" style={{ flexWrap: 'wrap' }}>
              <button type="button" className="btn o" onClick={() => doPrintKOT(inspectOrder)}>
                Print KOT
              </button>
              <button type="button" className="btn o" onClick={() => doPrintReceipt(inspectOrder)}>
                Print Receipt
              </button>
              {inspectOrder.status !== 'Completed' && inspectOrder.status !== 'Cancelled' && (
                <>
                  <button
                    type="button"
                    className="btn o"
                    style={{ color: 'var(--rd)' }}
                    onClick={() => advanceStatus(inspectOrder, 'Cancelled')}
                  >
                    Cancel
                  </button>
                  {NEXT_STATUS[inspectOrder.status] ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => advanceStatus(inspectOrder)}
                    >
                      Mark {NEXT_STATUS[inspectOrder.status]}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => settleTable(inspectOrder)}
                    >
                      Settle &amp; Complete
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Manual Barcode Scan Modal */}
      {scanModalOpen && (
        <div className="mb2" onClick={() => setScanModalOpen(false)}>
          <div className="md" onClick={(e) => e.stopPropagation()}>
            <div className="mh">
              <h3 style={{ margin: 0 }}>Scan Order Barcode</h3>
              <button type="button" className="mx" onClick={() => setScanModalOpen(false)}>
                <PosIcon name="x" size={18} />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (manualCode.trim()) {
                  handleBarcodeScan(manualCode.trim())
                  setManualCode('')
                  setScanModalOpen(false)
                }
              }}
            >
              <div className="mbd fl">
                <label htmlFor="manual-barcode" style={{ marginTop: 0 }}>
                  Order Code or Barcode
                </label>
                <input
                  id="manual-barcode"
                  type="text"
                  autoFocus
                  placeholder="Enter e.g. #8F2A19BC or scan now..."
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                />
              </div>
              <div className="mf">
                <button type="button" className="btn o" onClick={() => setScanModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn">
                  Lookup Order
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
