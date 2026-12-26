// One definition per upload type: columns, header aliases and how re-uploads are keyed.
export type Field = { k: string; label: string; kind: 't' | 'n' | 'd'; req?: boolean; a: string[] };
export type TypeDef = { id: string; label: string; key: 'date' | 'month' | 'rowdate' | 'none'; hint: RegExp; fields: Field[] };
const f = (k: string, label: string, kind: 't' | 'n' | 'd', a: string[] = [], req = false): Field => ({ k, label, kind, a: [label, ...a], req });
const item = f('item_code', 'Item Code', 't', ['Item No.', 'Item No', 'ItemCode', 'SKU Code', 'Product Code', 'Code', 'SKU'], true);
const name = f('name', 'Item Name', 't', ['Item Description', 'Description', 'Item/Service Description', 'ItemName', 'Product Name']);
const brand = f('brand', 'Brand', 't', ['Brand Name', 'Manufacturer']);
const wh = f('warehouse', 'Warehouse', 't', ['Warehouse Name', 'Whse Name', 'WhsName', 'Whse', 'Whs. Code', 'Whs Code', 'Branch', 'Store', 'Location', 'Warehouse Code']);
const weeks = [6, 5, 4, 3, 2, 1].map(i => f('week' + i, 'Week-' + i, 'n', [`Week ${i}`, `Week-${i} Sales`]));
const months = [3, 2, 1].map(i => f('month' + i, 'Month-' + i, 'n', [`Month ${i}`, `Month-${i} Sales`]));

export const TYPES: TypeDef[] = [
  { id: 'forecast', label: 'Sales Forecast', key: 'month', hint: /forecast/i, fields: [item, name,
    f('item_status', 'Item status', 't'), f('category', 'Sub Category 3', 't', ['Sub Category', 'Category']), brand,
    f('month_qty', 'Month qty', 'n', ['Forecast Qty', 'Forecast', 'Month Quantity'], true), f('month_value', 'Month value', 'n', ['Forecast Value']),
    f('total_qty', 'Total qty', 'n'), f('total_value', 'Total value', 'n'), f('flags', 'Flags', 't')] },
  { id: 'replen', label: '45 Days Replenish (45+90)', key: 'date', hint: /45|replen/i, fields: [item, name,
    f('category', 'ItmsGrpNam', 't', ['Item Group', 'Group Name', 'Category']), brand, f('managed_by', 'Managed By', 't'), ...weeks,
    f('six_weeks', '6-Weeks Total Sales', 'n', ['6 Weeks Total Sales']), ...months,
    f('three_months', '3-Months Total Sales', 'n', ['3 Months Total Sales']),
    f('min_stock', 'Min Stock', 'n'), f('max_stock', 'Max Stock', 'n'), f('to_min', 'Stock to Min-Qty', 'n'), f('to_max', 'Stock to Max-Qty', 'n'),
    f('in_stock', 'In Stock', 'n', ['Instock', 'Stock'], true), f('last_sales_date', 'Last Sales Date', 'd'), f('min_price', 'Min Price', 'n'),
    f('last_purchase_date', 'Last Purchase Date', 'd'), f('last_purchase_qty', 'Last Purchase Qty', 'n'), f('last_purchase_price', 'Last Purchase Price', 'n'),
    f('last_expenditure', 'Last Expenditure', 'n'), f('open_po_date', 'Open Po Date', 'd'), f('open_po_num', 'Open Po Num', 't'), f('open_po_qty', 'Open Po Qty', 'n'),
    f('last_supplier', 'Last Supplier Name', 't', ['Last Supplier'])] },
  { id: 'openpo', label: 'PO Status (open po)', key: 'date', hint: /open.?po|po.?status/i, fields: [item, name,
    f('sap_link', 'SAP Link', 't'), f('doc_num', 'Doc.Num', 't', ['Doc Num', 'PO Number', 'Document Number', 'DocNum']), f('posting_date', 'Posting Date', 'd', ['PO Date']),
    f('vendor', 'Vendor Name', 't', ['Supplier Name', 'Vendor', 'Supplier']), f('barcode', 'Barcode', 't'), f('sku', 'SKU', 't'), brand,
    f('qty', 'Quantity', 'n', ['Qty']), f('unit_price', 'Unit Price', 'n', ['Price']), f('line_total', 'Line Total', 'n'),
    f('remaining', 'Remaining Open Quantity', 'n', ['Open Qty', 'Remaining Qty', 'Open Quantity'], true), f('row_status', 'Row Status', 't', ['Status', 'Line Status'])] },
  { id: 'base', label: 'Brand Handlers (base)', key: 'none', hint: /^base$|handler/i, fields: [f('brand', 'Brand', 't', ['Brand Name'], true), f('managed_by', 'Managed By', 't', ['Handler', 'Buyer', 'Specialist', 'Brand Handler'], true)] },
  { id: 'supplier', label: 'Supplier list (names and codes)', key: 'none', hint: /supplier|vendor/i, fields: [f('code', 'Supplier code', 't', ['BP Code', 'Vendor Code', 'CardCode'], true), f('supplier', 'Supplier name', 't', ['BP Name', 'Vendor Name', 'CardName'], true)] },
  { id: 'stock', label: 'Stock', key: 'date', hint: /stock/i, fields: [item, name, brand, wh, f('qty', 'In Stock', 'n', ['Stock', 'Qty', 'Quantity', 'On Hand', 'OnHand', 'Stock Qty', 'Closing Stock'], true), f('date', 'Date', 'd', ['Stock Date', 'Report Date'])] },
  { id: 'sales', label: 'Sales', key: 'rowdate', hint: /sale/i, fields: [item, name, brand, wh, f('qty', 'Quantity', 'n', ['Qty', 'Sold Qty', 'Sales Qty'], true), f('value', 'Line Total', 'n', ['Amount', 'Sales Value', 'Value', 'Net Amount']), f('date', 'Date', 'd', ['Posting Date', 'Invoice Date', 'Doc Date', 'Sales Date'])] },
  { id: 'purchase', label: 'Purchase', key: 'rowdate', hint: /purchase|grn/i, fields: [item, name, brand, wh, f('qty', 'Quantity', 'n', ['Qty', 'Received Qty', 'Purchase Qty'], true), f('price', 'Price', 'n', ['Unit Price', 'Cost']), f('vendor', 'Vendor Name', 't', ['Supplier Name', 'Vendor', 'Supplier']), f('date', 'Date', 'd', ['Posting Date', 'GRN Date', 'Doc Date', 'Purchase Date'])] },
  { id: 'itemmaster', label: 'Item Master', key: 'date', hint: /master/i, fields: [item, { ...name, req: true }, brand, f('category', 'Category', 't', ['Sub Category 3', 'Item Group', 'ItmsGrpNam', 'Sub Category']), f('rrp', 'RRP', 'n', ['MRP', 'Retail Price', 'Selling Price']), f('cost', 'Unit Cost', 'n', ['Cost', 'Item Cost', 'Avg Cost'])] },
  { id: 'ageing', label: 'Ageing', key: 'date', hint: /age?ing/i, fields: [item, name, brand, wh, f('qty', 'Quantity', 'n', ['Qty', 'Stock', 'In Stock', 'Total Qty'], true), f('value', 'Value', 'n', ['Stock Value', 'Amount']), f('days', 'Days', 'n', ['Age', 'Ageing Days', 'Age Days'])] },
  { id: 'eol', label: 'End of life (EOL)', key: 'date', hint: /\beol\b|end.?of.?life/i, fields: [item, name, brand, f('history', 'Procurement History', 't', ['EOL Status', 'EOL'], true),
    f('updated_on', 'Updated date', 'd', ['Update Date', 'EOL Date']), f('updated_by', 'EOL updated by', 't', ['Managed By', 'Updated By']), f('mail', 'Mail subject and time', 't', ['Subject-Time(Mail Data)', 'Subject-Time (Mail Data)', 'Subject-Time']), f('notes', 'Notes', 't', ['Note', 'Remarks'])] },
  { id: 'plansheet', label: 'Purchase Request - Data (current Google Sheet)', key: 'month', hint: /purchase.?request/i, fields: [item, name, brand,
    f('f0', 'This month forecast', 'n', [], true), f('f1', 'Next month forecast', 'n'), f('f2', 'Month after forecast', 'n'),
    f('additional', 'Additional Forecast', 'n'), f('opening', 'Opening Stock', 'n', [], true), f('purchased', 'Purchased this month', 'n', [], true), f('corporate', 'Corporate Sellout this month', 'n', [], true),
    f('net', 'Opening + Purchased this month without Corporate Sellout', 'n', [], true), f('current', 'Current Stock (Retail stock)', 'n', ['Current Stock']), f('open_po', 'Open PO Qty', 'n'), f('cost', 'Unit Cost (QAR)', 'n', ['Unit Cost'])] },
];
export const typeById = (id: string) => TYPES.find(t => t.id === id);
export const brandKey = (b: unknown) => String(b ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
