/** A proposal's total in cents: the sum of quantity × unit price of its lines. */
export function proposalTotal(items: Array<{ quantity: number; unitPrice: number }>): number {
  return items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
}

/** A sent proposal whose last day (`yyyy-mm-dd`) is before `today` (Madrid) can't be accepted. */
export function proposalExpired(status: string, validUntil: string | null, today: string): boolean {
  return status === 'SENT' && validUntil !== null && validUntil < today;
}
