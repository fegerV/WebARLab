// Tiny reporter: every check prints PASS, FAIL or SKIP and ends in a summary.
export function createReporter(label = '') {
  const results = []
  const log = (line) => console.log(label ? `[${label}] ${line}` : line)
  return {
    results,
    pass(name, detail = '') {
      results.push({status: 'PASS', name, detail})
      log(`PASS ${name}${detail ? ` (${detail})` : ''}`)
    },
    fail(name, detail = '') {
      results.push({status: 'FAIL', name, detail})
      log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
    },
    skip(name, detail = '') {
      results.push({status: 'SKIP', name, detail})
      log(`SKIP ${name}${detail ? ` — ${detail}` : ''}`)
    },
    check(name, condition, detail = '') {
      if (!condition) {
        console.log(`[DEBUG] Failing check: ${name}`)
        console.log(`[DEBUG] Detail: ${detail}`)
        console.log(`[DEBUG] Condition type: ${typeof condition}`)
        console.log(`[DEBUG] Condition value: ${condition}`)
        try {
          console.log(`[DEBUG] condition serialized:`, JSON.stringify(condition, null, 2))
        } catch (err) {
          console.log(`[DEBUG] Failed to serialize:`, err.message)
        }
      }
      if (condition) this.pass(name, detail)
      else this.fail(name, detail)
      return Boolean(condition)
    },
    get failed() {
      return results.filter((r) => r.status === 'FAIL').length
    },
    get skipped() {
      return results.filter((r) => r.status === 'SKIP').length
    },
    summary() {
      const passed = results.filter((r) => r.status === 'PASS').length
      log(`Итого: ${passed} PASS, ${this.failed} FAIL, ${this.skipped} SKIP`)
      return this.failed === 0
    },
  }
}

export async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}
