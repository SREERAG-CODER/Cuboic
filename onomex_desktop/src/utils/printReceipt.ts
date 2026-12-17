import { type Order } from './printKOT'

export interface ReceiptPrintOptions {
  restaurantName?: string
  restaurantAddress?: string
  restaurantPhone?: string
  currencySymbol?: string
  paperWidth?: '80mm' | '58mm'
  includeBarcode?: boolean
  barcodeFormat?: 'short' | 'full'
}

export const printReceipt = async (
  order: Order,
  printerName: string,
  options?: ReceiptPrintOptions
) => {
  if (!window.ipcRenderer) {
    throw new Error('Printing is only available in the desktop app.')
  }
  if (!printerName) {
    throw new Error('No printer selected.')
  }

  const restaurantName = options?.restaurantName || order.restaurant?.name || 'RESTAURANT RECEIPT'
  const restaurantAddress = options?.restaurantAddress || order.restaurant?.address || ''
  const restaurantPhone = options?.restaurantPhone || order.restaurant?.contactNumber || ''
  const currency = options?.currencySymbol || 'Rs. '
  const width = options?.paperWidth || '80mm'

  const printData: Record<string, unknown>[] = [
    // Header
    {
      type: 'text',
      value: restaurantName.toUpperCase(),
      style: { fontWeight: '800', textAlign: 'center', fontSize: '18px', fontFamily: 'monospace' }
    }
  ]

  if (restaurantAddress) {
    printData.push({
      type: 'text',
      value: restaurantAddress,
      style: { textAlign: 'center', fontSize: '11px', fontFamily: 'monospace', color: '#000' }
    })
  }

  if (restaurantPhone) {
    printData.push({
      type: 'text',
      value: `Tel: ${restaurantPhone}`,
      style: { textAlign: 'center', fontSize: '11px', fontFamily: 'monospace', color: '#000' }
    })
  }

  printData.push(
    {
      type: 'text',
      value: '<div style="border-top:2px solid #000; margin:4px 0; width:100%;"></div>',
      style: { width: '100%' }
    },
    {
      type: 'text',
      value: 'TAX INVOICE / CASH RECEIPT',
      style: { textAlign: 'center', fontWeight: '700', fontSize: '12px', fontFamily: 'monospace' }
    },
    {
      type: 'text',
      value: '<div style="border-top:1px dashed #000; margin:3px 0; width:100%;"></div>',
      style: { width: '100%' }
    },
    // Order Meta Info
    {
      type: 'text',
      value: `<div style="display:flex; justify-content:space-between; font-family:monospace; font-size:11px;"><span>Order: #${order.id.slice(-8).toUpperCase()}</span><span>${new Date(order.createdAt).toLocaleDateString()}</span></div>`,
      style: { width: '100%' }
    },
    {
      type: 'text',
      value: `<div style="display:flex; justify-content:space-between; font-family:monospace; font-size:11px;"><span>Time: ${new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><span>Type: ${order.orderType === 'Takeaway' ? 'TAKEAWAY' : (order.table?.table_number ? `TABLE ${order.table.table_number}` : 'COUNTER')}</span></div>`,
      style: { width: '100%' }
    }
  )

  if (order.customer?.name || order.customer?.phone) {
    printData.push({
      type: 'text',
      value: `<div style="display:flex; justify-content:space-between; font-family:monospace; font-size:11px;"><span>Customer: ${order.customer.name || 'Guest'}</span><span>${order.customer.phone || ''}</span></div>`,
      style: { width: '100%' }
    })
  }

  printData.push(
    {
      type: 'text',
      value: '<div style="border-top:1px dashed #000; margin:3px 0; width:100%;"></div>',
      style: { width: '100%' }
    },
    // Column Headers
    {
      type: 'text',
      value: `<div style="display:flex; justify-content:space-between; font-family:monospace; font-size:11px; font-weight:bold; border-bottom:1px solid #000; padding-bottom:2px;">
        <span style="flex:2.4; text-align:left;">ITEM</span>
        <span style="flex:0.6; text-align:center;">QTY</span>
        <span style="flex:1.0; text-align:right; padding-right:4px;">RATE</span>
        <span style="flex:1.1; text-align:right;">AMOUNT</span>
      </div>`,
      style: { width: '100%' }
    }
  )

  // Items
  order.items.forEach(item => {
    const itemTotal = (item.quantity * item.unitPrice).toFixed(2)
    printData.push({
      type: 'text',
      value: `<div style="display:flex; justify-content:space-between; font-family:monospace; font-size:11px; padding:2px 0;">
        <span style="flex:2.4; text-align:left; word-break:break-word;">${item.name}</span>
        <span style="flex:0.6; text-align:center;">${item.quantity}</span>
        <span style="flex:1.0; text-align:right; padding-right:4px;">${item.unitPrice.toFixed(2)}</span>
        <span style="flex:1.1; text-align:right;">${itemTotal}</span>
      </div>`,
      style: { width: '100%' }
    })
  })

  // Calculations / Totals
  printData.push(
    {
      type: 'text',
      value: '<div style="border-top:1px dashed #000; margin:3px 0; width:100%;"></div>',
      style: { width: '100%' }
    },
    {
      type: 'text',
      value: `<div style="display:flex; justify-content:space-between; font-family:monospace; font-size:11px; padding:2px 0;"><span>Subtotal:</span><span>${currency}${order.subtotal.toFixed(2)}</span></div>`,
      style: { width: '100%' }
    }
  )

  if (order.tax && order.tax > 0) {
    printData.push({
      type: 'text',
      value: `<div style="display:flex; justify-content:space-between; font-family:monospace; font-size:11px; padding:2px 0;"><span>Taxes / GST:</span><span>${currency}${order.tax.toFixed(2)}</span></div>`,
      style: { width: '100%' }
    })
  }

  printData.push(
    {
      type: 'text',
      value: '<div style="border-top:2px solid #000; margin:4px 0; width:100%;"></div>',
      style: { width: '100%' }
    },
    // Grand Total (Big & Bold)
    {
      type: 'text',
      value: `<div style="display:flex; justify-content:space-between; font-family:monospace; font-size:14px; font-weight:800; padding:3px 0;"><span>GRAND TOTAL:</span><span>${currency}${order.total.toFixed(2)}</span></div>`,
      style: { width: '100%' }
    },
    {
      type: 'text',
      value: '<div style="border-top:2px solid #000; margin:4px 0; width:100%;"></div>',
      style: { width: '100%' }
    }
  )

  // Payment status & mode
  const paymentMethod = order.payment?.method || 'Counter'
  const paymentStatus = order.payment?.status || 'Pending'
  printData.push({
    type: 'text',
    value: `<div style="display:flex; justify-content:space-between; font-family:monospace; font-size:12px; font-weight:bold; margin-top:2px;"><span>Payment Mode: ${paymentMethod}</span><span>[${paymentStatus.toUpperCase()}]</span></div>`,
    style: { width: '100%' }
  })

  if (order.notes) {
    printData.push({
      type: 'text',
      value: `<div style="font-family:monospace; font-size:11px; margin-top:4px;">Notes: ${order.notes}</div>`,
      style: { width: '100%' }
    })
  }

  // Barcode Section for Barcode Scanner Detection
  const isBarcodeEnabled = options?.includeBarcode !== undefined 
    ? options.includeBarcode 
    : localStorage.getItem('onomex_print_barcode') !== 'false'

  if (isBarcodeEnabled && order.id) {
    const barcodeFormat = options?.barcodeFormat || (localStorage.getItem('onomex_barcode_format') as 'short' | 'full' | null) || 'short'
    const barcodeValue = barcodeFormat === 'full' 
      ? order.id 
      : (order.id.length > 8 ? order.id.slice(-8).toUpperCase() : order.id.toUpperCase())

    printData.push(
      {
        type: 'text',
        value: '<div style="border-top:1px dashed #000; margin:4px 0 2px 0; width:100%;"></div>',
        style: { width: '100%' }
      },
      {
        type: 'barCode',
        value: barcodeValue,
        height: 40,
        width: 1,
        displayValue: true,
        fontsize: 11,
        style: {
          display: 'block',
          width: '100%',
          textAlign: 'center',
          margin: '4px auto 2px auto'
        }
      },
      {
        type: 'text',
        value: '<div style="text-align:center; font-size:10px; font-family:monospace; color:#000; letter-spacing:1px; margin-top:2px;">SCAN BARCODE TO DETECT ORDER</div>',
        style: { width: '100%' }
      }
    )
  }

  // Footer & Feed
  printData.push(
    {
      type: 'text',
      value: '<div style="border-top:1px dashed #000; margin:6px 0; width:100%;"></div>',
      style: { width: '100%' }
    },
    {
      type: 'text',
      value: '*** THANK YOU FOR DINING WITH US! ***',
      style: { textAlign: 'center', fontWeight: '700', fontSize: '12px', fontFamily: 'monospace' }
    },
    {
      type: 'text',
      value: 'Please visit us again!',
      style: { textAlign: 'center', fontSize: '11px', fontFamily: 'monospace', color: '#000' }
    },
    // Feed space before cutter
    {
      type: 'text',
      value: '&nbsp;',
      style: { height: '35px', margin: '20px 0' }
    }
  )

  const result = await window.ipcRenderer.invoke<{ success: boolean; error?: string }>('print:receipt', printerName, printData, { width })
  if (!result.success) {
    throw new Error(result.error || 'Failed to print receipt')
  }
  return result
}

// Function to print a test receipt to verify printer connection and alignment
export const printTestReceipt = async (
  printerName: string, 
  paperWidth: '80mm' | '58mm' = '80mm',
  includeBarcode: boolean = true
) => {
  const mockOrder: Order = {
    id: 'ORD' + Math.floor(10000 + Math.random() * 90000),
    orderType: 'DineIn',
    table: { id: 't1', table_number: '1' },
    items: [
      { name: 'Special Chicken Biryani', quantity: 1, unitPrice: 280 },
      { name: 'Butter Naan', quantity: 2, unitPrice: 45 },
      { name: 'Fresh Lime Soda', quantity: 1, unitPrice: 70 }
    ],
    subtotal: 440,
    tax: 22,
    total: 462,
    status: 'Confirmed',
    payment: {
      method: 'Cash',
      status: 'Paid'
    },
    notes: 'Extra spicy, well done',
    createdAt: new Date().toISOString()
  }

  return printReceipt(mockOrder, printerName, {
    restaurantName: 'TEST PRINT RECEIPT',
    restaurantAddress: '123 Food Street, Downtown',
    restaurantPhone: '+91 98765 43210',
    paperWidth,
    includeBarcode
  })
}
