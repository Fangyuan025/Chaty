/** One line of the right-click menu. */
export interface MenuItem {
  label: string;
  action: () => void;
  disabled?: boolean;
  /** It takes something away: said in the colour of that. */
  danger?: boolean;
}

const offered = new WeakMap<Event, MenuItem[]>();

/** What the thing under the pointer can do, for this right click's menu
 *  (ContextMenu, which hears the click last). */
export function offerItems(e: { nativeEvent: Event }, items: MenuItem[]): void {
  offered.set(e.nativeEvent, items);
}

export function itemsOffered(e: Event): MenuItem[] | undefined {
  return offered.get(e);
}
