/**
 * Base for aggregates that raise domain events. Events are collected while the aggregate changes,
 * then the repository takes them with pullEvents() and writes them to the outbox in the same
 * transaction as the change, so an event is never lost and never sent for a change that rolled back.
 */
export abstract class AggregateRoot<TEvent> {
  private pendingEvents: TEvent[] = [];

  protected raise(event: TEvent): void {
    this.pendingEvents.push(event);
  }

  /** Returns the events raised since the last call, and forgets them. */
  pullEvents(): TEvent[] {
    const events = this.pendingEvents;
    this.pendingEvents = [];
    return events;
  }

  /** Events raised but not pulled yet (for tests and assertions). */
  peekEvents(): readonly TEvent[] {
    return this.pendingEvents;
  }
}
