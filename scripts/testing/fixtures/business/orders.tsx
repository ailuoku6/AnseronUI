import { Button, View, useState } from '@anseronui/ui';
import { subtotal } from './pricing.js';

type Line = { units: number; price: number };

/**
 * @domain 0 100
 * @length 3
 * @prove result.total >= 0 && result.total <= 30000
 * @prove result.count === 3
 */
export function invoice(lines: readonly Line[]) {
  let total = 0;
  for (const line of lines) {
    total += subtotal(line.units, line.price);
  }
  return { total, count: lines.length };
}

/**
 * @domain -50 50
 * @prove result.half === n
 * @prove n < 0 ? result.rest <= 0 : result.rest >= 0
 * @prove result.rest > -3 && result.rest < 3
 */
export function split(n: number) {
  const twice = n * 2;
  return { half: twice / 2, rest: n % 3 };
}

/**
 * @domain 0 10
 * @unroll 3
 * @prove result === values[0] + values[1] + values[2]
 */
export function sum(values: [number, number, number]) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
  }
  return sum;
}

/**
 * @domain 0 4
 * @unroll 4
 * @prove result === n * 2
 */
export function double(n: number): number {
  if (n === 0) return 0;
  return 2 + double(n - 1);
}

/**
 * @domain 0 100
 * @prove result >= 0 && result <= 100
 */
export async function discounted(response: Promise<number>, coupon: number) {
  try {
    const price = await response;
    if (price < coupon) return 0;
    return price - coupon;
  } catch {
    return 0;
  }
}

interface Order { paid: boolean; shipped: boolean; cancelled: boolean }
/**
 * @initial {paid: false, shipped: false, cancelled: false}
 * @invariant !state.shipped || state.paid
 * @invariant !state.cancelled || !state.shipped
 * @prove !state.cancelled || result.cancelled
 */
export function order(state: Order, action: 'pay' | 'ship' | 'cancel'): Order {
  if (state.cancelled) return state;
  if (action === 'pay') return { ...state, paid: true };
  if (action === 'ship' && state.paid) return { ...state, shipped: true };
  if (action === 'cancel' && !state.shipped) return { ...state, cancelled: true };
  return state;
}

type Search = { latest: number; shown: number; value: number };
type Message = { kind: 'start' | 'response'; id: number; value: number };

/**
 * @domain 0 1000000
 * @initial {latest: 0, shown: 0, value: 0}
 * @invariant state.shown === 0 || state.shown === state.latest
 * @prove result.latest >= state.latest
 * @prove event.kind !== 'response' || event.id === state.latest || result.value === state.value
 */
export function search(state: Search, event: Message): Search {
  if (event.kind === 'start' && event.id > state.latest)
    return { latest: event.id, shown: 0, value: 0 };
  if (event.kind === 'response' && event.id === state.latest)
    return { ...state, shown: event.id, value: event.value };
  return state;
}

/**
 * @domain 0 10
 * @invariant count >= 0 && count <= 10
 * @prove event !== 2 || result === 0
 */
export function Quantity() {
  const [count, setCount] = useState(0);
  return <View>
    <Button testID="add" title="+" onClick={() => setCount(n => n < 10 ? n + 1 : n)} />
    <Button testID="remove" title="-" onClick={() => setCount(n => n > 0 ? n - 1 : n)} />
    <Button testID="reset" title="Reset" onClick={() => setCount(0)} />
  </View>;
}

/**
 * @domain -20 20
 * @prove result * 2 === value
 */
export function half(value: number) {
  return value / 2;
}

/**
 * @domain 0 50
 * @requires n % 3 === 0
 * @prove result * 3 === n
 */
export function thirds(n: number) {
  return n / 3;
}

/**
 * @domain 0 4
 * @unroll 4
 * @prove result === n
 */
export function walk(n: number) {
  let i = 0;
  while (i < n) i++;
  return i;
}

/**
 * @initial 0
 * @domain 0 4
 * @invariant total >= 0 && total <= 4
 */
export function capped(total: number, add: number) {
  return total + add <= 4 ? total + add : total;
}

/**
 * @domain 0 20
 * @prove result >= 0 && result <= 40
 */
export async function retryPrice(response: Promise<number>) {
  return response.then(value => value * 2).catch(() => 0);
}

/**
 * @domain 0 10
 * @invariant count >= 0 && count <= 10
 */
export function Snapshot() {
  const [count, setCount] = useState(0);
  return <Button testID="buy" title="buy" onClick={() => setCount(count < 10 ? count + 1 : count)} />;
}
