import { Thing } from './thing'
@Component({
  selector: 'shop-view',
  template: `
<div class="x">{{ name }}</div>
}
`,
})
export class ShopView<T extends { id: number }> extends Base<T> {
  private readonly names = new Map<string, number>()
  onSell = async (id: number): Promise<void> => {
    await this.send(id)
  }
  static #secret = 4
  get total(): number {
    return this.names.size / 2 / 1
  }
  @Input()
  label(text: string): { a: number; b: string } {
    const re = /[}"'`]{2}\/\}/g
    return { a: 1, b: text.replace(re, '') }
  }
  constructor(private readonly api: Api, private log = { on: true }) {
    super()
  }
  *walk() {
    yield 1
  }
  async 'odd name'() {
    return 1
  }
}
export type Mood =
  | { kind: 'calm' }
  | { kind: 'busy'; level: number }
export interface Ticket {
  id: number
}
export const addTax = (n: number) =>
  n * 1.2
export const pickOne = <T,>(
  list: T[],
  { at = 0 }: { at?: number } = {},
): T => {
  return list[at]
}
export function page(name: string): string {
  const inner = `
function notMe() {
${name ? `<b>${name.toUpperCase()} }</b>` : '{'}
`
  return inner
}
export default async function* stream(a: string) {
  yield a
}
export const enum Level { Low, High }
export abstract class Empty {}
declare function outside(a: number): void
