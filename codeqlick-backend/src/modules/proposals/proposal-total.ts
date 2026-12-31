/** A proposal's total in cents: the sum of quantity × unit price of its lines. */
export function proposalTotal(items: Array<{ quantity: number; unitPrice: number }>): number {
  return items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
}
