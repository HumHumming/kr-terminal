'use strict'
const api = {
  start() {
    return `a
}
b`
  },
  stop: function () {
    return 1
  },
  pause: (x) => x + 1,
  async *pull(n) { yield n },
}
App.prototype.render = function (list) {
  return list.map((x) => {
    return x / 2
  }).join('/')
}
const half = (a) => a / 2, twice = (a) => {
  return a * 2
}
const wrapped = debounce(function () {
  tick()
}, 50)
var old = function named(a) {
  return a
}
exports.load = async (file) => {
  if (/\{/.test(file)) return null
  return file
}
const makeIt = memo(({ a, b }) => {
  return a + b
})
class Queue {
  items = []
  push = (x) => {
    this.items.push(x)
  }
  static create() { return new Queue() }
  #hide() {
    return 1
  }
  size
  ()
  {
    return this.items.length
  }
}
function last(a, b = {}, { c } = {}) { // {
  return a
}
it('sells a lamp', () => {
  expectSale(1)
})
