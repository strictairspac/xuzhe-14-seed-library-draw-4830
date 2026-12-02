import type { AllocationPlan, CropPlan, Item, Parameters, Result } from '../core/types'

const whole = (value: string | number | undefined, min = 0, max = 100) => Math.min(max, Math.max(min, Math.floor(Number(value) || 0)))
const cropOf = (item: Item) => String(item.values.crop ?? '').trim()

/**
 * 有留种底线的分层公平分配（纯函数）。
 * 每个品种单独扣除整袋底种后，每轮让尚未满足的申请者各取一袋。
 * 顺序由首种优先开关和起始轮转号决定；轮转号相同按登记编号稳定排序。
 * 不跨品种替换，不分拆种袋。
 */
export function buildPlan(items: Item[], parameters: Parameters): AllocationPlan {
  const crops = new Map<string, { supply: number; applications: Item[] }>()
  for (const item of items) {
    const crop = cropOf(item)
    if (!crop) continue
    const bucket = crops.get(crop) ?? { supply: 0, applications: [] }
    if (item.values.kind === '种袋批次') bucket.supply += whole(item.values.packs)
    if (item.values.kind === '申领') bucket.applications.push(item)
    crops.set(crop, bucket)
  }
  const requestedReserve = whole(parameters.reserve, 0, 30)
  const start = whole(parameters.start, 1, 100)
  const cropPlans: CropPlan[] = [...crops].map(([crop, bucket]) => {
    const reserve = Math.min(bucket.supply, requestedReserve)
    const available = bucket.supply - reserve
    let remaining = available
    const applicants = bucket.applications.map(item => ({
      itemId: item.id,
      name: item.name,
      crop,
      member: String(item.values.member ?? ''),
      turn: whole(item.values.turn, 0, 100),
      demand: whole(item.values.packs),
      given: 0,
      sortGroup: parameters.priority === '首种户' && item.values.member !== '首种户' ? 1 : 0,
      rotation: (whole(item.values.turn, 1, 100) - start + 100) % 100,
    })).sort((a, b) => a.sortGroup - b.sortGroup || a.rotation - b.rotation || a.itemId.localeCompare(b.itemId))
    for (let round = 0; remaining > 0 && applicants.some(entry => entry.demand > round); round += 1) {
      for (const entry of applicants) {
        if (entry.demand <= round || remaining === 0) continue
        entry.given += 1
        remaining -= 1
      }
    }
    return {
      crop,
      supply: bucket.supply,
      requestedReserve,
      reserve,
      reserveShortfall: reserve < requestedReserve,
      available,
      issued: available - remaining,
      applicants,
    }
  })
  return {
    crops: cropPlans,
    assigned: cropPlans.reduce((sum, entry) => sum + entry.issued, 0),
    reserved: cropPlans.reduce((sum, entry) => sum + entry.reserve, 0),
    underserved: cropPlans.reduce((sum, entry) => sum + entry.applicants.filter(entry => entry.given < entry.demand).length, 0),
    requestedReserve,
  }
}

export function evaluate(items: Item[], parameters: Parameters): Result {
  const plan = buildPlan(items, parameters)
  const { crops: perCrop } = plan
  const applicants = perCrop.flatMap(entry => entry.applicants)
  const critical = perCrop.filter(entry => entry.reserveShortfall)
  return {
    headline: applicants.length ? `已分出 ${plan.assigned} 袋，留种 ${plan.reserved} 袋` : '等待邻里申领记录',
    summary: critical.length ? `${critical.map(entry => entry.crop).join('、')} 的实有种袋低于目标留存量，请先补种。` : `${plan.underserved} 户需要补发。每种余下的底种已排除在当轮分配之外。`,
    metrics: [
      { label: '开袋品种', value: String(perCrop.filter(entry => entry.issued > 0).length), detail: '本轮至少发出一袋' },
      { label: '未足额申领', value: String(plan.underserved), detail: '留给下一轮补发' },
      { label: '留种底量', value: `${plan.reserved} 袋`, detail: `目标每品种 ${plan.requestedReserve} 袋` },
    ],
    findings: perCrop.flatMap(entry => entry.applicants.map((entry) => ({
      id: entry.itemId,
      title: entry.name,
      detail: `${entry.crop} · ${entry.member} · 轮转签 ${entry.turn}`,
      value: `${entry.given} / ${entry.demand} 袋`,
      tone: entry.given === entry.demand ? 'good' : 'warn',
    }))),
    plot: { title: '品种分袋和实存种袋', unit: '袋', variant: 'bars', marks: perCrop.map(entry => ({ label: entry.crop, value: entry.issued, limit: entry.supply, group: `留种 ${entry.reserve} 袋` })) },
    plan,
  }
}
