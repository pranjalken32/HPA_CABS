import {
  getInclusiveOverlapDays,
  addLocalDays,
  getWeekEnd,
  getWeeksCoveringRange,
  getWeeksForMonth,
  lastDayOfMonth,
  type WeekRange,
} from './date'

export const DRIVER_PAID_CATEGORIES = ['driver_advance', 'driver_incentive'] as const

export function isDriverPaidExpense(
  expense: { category: string; driver_profile_id?: number | null; note?: string | null },
  driver: { id: number; name: string }
): boolean {
  if (!DRIVER_PAID_CATEGORIES.includes(expense.category as typeof DRIVER_PAID_CATEGORIES[number])) return false
  if (expense.driver_profile_id === driver.id) return true
  const name = driver.name.trim().toLowerCase()
  return name.length > 0 && (expense.note?.toLowerCase().includes(name) ?? false)
}

export interface SalaryProration {
  amount: number
  workingDays: number
  totalDays: number
}

export function prorateSalary(
  monthlySalary: number,
  startDate: string,
  endDate: string | null,
  year: number,
  month: number,
  periodEnd?: string
): SalaryProration {
  const totalDays = lastDayOfMonth(year, month)
  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`
  const monthEnd = `${monthPrefix}-${String(totalDays).padStart(2, '0')}`
  const workingDays = getInclusiveOverlapDays(
    startDate,
    endDate,
    `${monthPrefix}-01`,
    periodEnd && periodEnd < monthEnd ? periodEnd : monthEnd
  )
  return {
    amount: Math.round((monthlySalary / totalDays) * workingDays),
    workingDays,
    totalDays,
  }
}

export interface WeeklySalaryProration {
  amount: number
  daysByMonth: Record<string, number>
}

export function prorateSalaryForWeek(
  monthlySalary: number,
  employmentStart: string,
  employmentEnd: string | null,
  week: WeekRange
): WeeklySalaryProration {
  const daysByMonth: Record<string, number> = {}
  let amount = 0
  let cursorMonth = week.start.slice(0, 7)
  const endMonth = week.end.slice(0, 7)

  while (cursorMonth <= endMonth) {
    const [year, month] = cursorMonth.split('-').map(Number)
    const monthStart = `${cursorMonth}-01`
    const monthEnd = `${cursorMonth}-${String(lastDayOfMonth(year, month)).padStart(2, '0')}`
    const periodStart = week.start > monthStart ? week.start : monthStart
    const periodEnd = week.end < monthEnd ? week.end : monthEnd
    if (periodStart <= periodEnd) {
      const days = getInclusiveOverlapDays(employmentStart, employmentEnd, periodStart, periodEnd)
      if (days > 0) {
        daysByMonth[cursorMonth] = days
        amount += (monthlySalary / lastDayOfMonth(year, month)) * days
      }
    }
    const nextMonth = month + 1
    const nextYear = year + (nextMonth > 12 ? 1 : 0)
    cursorMonth = `${nextYear}-${String(nextMonth > 12 ? 1 : nextMonth).padStart(2, '0')}`
  }

  return { amount: Math.round(amount * 100) / 100, daysByMonth }
}

export function getSettlementCarryForward(netPayable: number, settledAmount?: number): number {
  return settledAmount === undefined ? netPayable : netPayable - settledAmount
}

export interface WeeklyDriverProfile {
  id: number
  name: string
  start_date: string
  end_date: string | null
  monthly_salary: number
  pay_model?: 'salaried' | 'rental' | null
  daily_rent?: number
  security_deposit?: number
  car_id: number | null
  incentive_target: number
  incentive_base: number
  incentive_step: number
  incentive_slab: number
  daily_incentive_from?: string | null
  daily_incentive_slabs?: { revenue: number; incentive: number }[]
}

export function isRentalDriver(driver: { pay_model?: 'salaried' | 'rental' | null }): boolean {
  return driver.pay_model === 'rental'
}

export interface DailyIncentiveSlab {
  revenue: number
  incentive: number
}

export interface DailyIncentiveDay {
  date: string
  revenue: number
  incentive: number
  source: 'slab' | 'manual'
}

export interface DailyIncentiveResult {
  totalIncentive: number
  days: DailyIncentiveDay[]
}

export function calculateDailyIncentive(
  revenue: number,
  slabs: DailyIncentiveSlab[]
): number {
  const reached = slabs
    .filter((slab) => slab.revenue <= revenue)
    .sort((left, right) => right.revenue - left.revenue)
  return reached[0]?.incentive ?? 0
}

export function calculateDailyIncentivesForRange(
  incomes: { date: string; amount: number; car_id: number | null }[],
  carId: number | null,
  slabs: DailyIncentiveSlab[],
  startDate: string,
  endDate: string,
  manualIncentives: { date: string; amount: number }[] = []
): DailyIncentiveResult {
  if (startDate > endDate) return { totalIncentive: 0, days: [] }
  const manualByDate = new Map(manualIncentives.map((entry) => [entry.date, entry.amount]))
  const days: DailyIncentiveDay[] = []
  for (let date = startDate; date <= endDate; date = addLocalDays(date, 1)) {
    const revenue = carId
      ? incomes
        .filter((income) => income.car_id === carId && income.date === date)
        .reduce((sum, income) => sum + income.amount, 0)
      : 0
    const manualAmount = manualByDate.get(date)
    days.push({
      date,
      revenue,
      incentive: manualAmount ?? calculateDailyIncentive(revenue, slabs),
      source: manualAmount === undefined ? 'slab' : 'manual',
    })
  }
  return {
    totalIncentive: days.reduce((sum, day) => sum + day.incentive, 0),
    days,
  }
}

export function calculateWeeklyIncentiveWithDailyRule(
  incomes: { date: string; amount: number; car_id: number | null }[],
  carId: number | null,
  incentiveTarget: number,
  incentiveBase: number,
  incentiveStep: number,
  incentiveSlab: number,
  week: WeekRange,
  dailyIncentiveFrom: string | null | undefined,
  dailyIncentiveSlabs: DailyIncentiveSlab[],
  manualIncentives: { date: string; amount: number }[]
): { incentive: number; dailyIncentives: DailyIncentiveDay[] } {
  const manualForWeek = manualIncentives.filter(
    (entry) => entry.date >= week.start && entry.date <= week.end
  )
  const weekly = calculateWeeklyIncentiveForRange(
    incomes,
    carId,
    incentiveTarget,
    incentiveBase,
    incentiveStep,
    incentiveSlab,
    week
  )
  if (!dailyIncentiveFrom || week.end < dailyIncentiveFrom) {
    if (manualForWeek.length === 0) return { incentive: weekly.incentive, dailyIncentives: [] }
    const manualDays = calculateDailyIncentivesForRange(
      incomes,
      carId,
      [],
      week.start,
      week.end,
      manualForWeek
    ).days.filter((day) => day.source === 'manual')
    return {
      incentive: weekly.incentive + manualForWeek.reduce((sum, entry) => sum + entry.amount, 0),
      dailyIncentives: manualDays,
    }
  }

  const dailyStart = week.start > dailyIncentiveFrom ? week.start : dailyIncentiveFrom
  const daily = calculateDailyIncentivesForRange(
    incomes,
    carId,
    dailyIncentiveSlabs,
    dailyStart,
    week.end,
    manualForWeek
  )
  const preCutoffManual = manualForWeek.filter((entry) => entry.date < dailyIncentiveFrom)
  const preCutoffManualDays = calculateDailyIncentivesForRange(
    incomes,
    carId,
    [],
    week.start,
    addLocalDays(dailyStart, -1),
    preCutoffManual
  ).days.filter((day) => day.source === 'manual')
  return {
    incentive: preCutoffManual.reduce((sum, entry) => sum + entry.amount, 0) + daily.totalIncentive,
    dailyIncentives: [...preCutoffManualDays, ...daily.days],
  }
}

export interface WeeklySettlementLike {
  id: number
  driver_name: string
  driver_profile_id: number | null
  amount: number
  period_type: 'month' | 'week' | null
  period_start: string
  period_end: string
  settled_date: string
}

export interface WeeklySettlementRow {
  weekStart: string
  weekEnd: string
  salary: number
  incentive: number
  advance: number
  basePayable: number
  carryForward: number
  netPayable: number
  projected: boolean
  settlement: WeeklySettlementLike | undefined
  coveringSettlement: WeeklySettlementLike | undefined
  coveringPeriodStart: string | undefined
  coveringPeriodEnd: string | undefined
  coverage: 'none' | 'weekly' | 'monthly' | 'partial'
  settleable: boolean
  dailyIncentives: DailyIncentiveDay[]
}

export function deriveWeeklySettlementRows(
  driver: WeeklyDriverProfile,
  incomes: { date: string; amount: number; car_id: number | null }[],
  expenses: { date: string; amount: number; category: string; driver_profile_id?: number | null; note?: string | null }[],
  settlements: WeeklySettlementLike[],
  asOfDate: string,
  manualIncentives: { date: string; amount: number }[] = []
): WeeklySettlementRow[] {
  if (isRentalDriver(driver)) return []
  const rangeEnd = driver.end_date && driver.end_date < asOfDate ? driver.end_date : asOfDate
  if (driver.start_date > rangeEnd) return []

  let carryForward = 0
  return getWeeksCoveringRange(driver.start_date, rangeEnd)
    .filter((week) => week.start <= getWeekEnd(asOfDate))
    .map((week) => {
      const exactSettlement = settlements.find(
        (candidate) => (candidate.period_type ?? 'month') === 'week' && candidate.period_start === week.start
      )
      const overlappingMonthlySettlements = settlements.filter(
        (candidate) => (
          (candidate.period_type ?? 'month') === 'month' &&
          candidate.period_start <= week.end &&
          candidate.period_end >= week.start
        )
      )
      const coveringSettlement = exactSettlement ? undefined : overlappingMonthlySettlements.find(
        (candidate) => candidate.period_start <= week.end && candidate.period_end >= week.end
      ) ?? overlappingMonthlySettlements[0]
      const weekDays = Array.from({ length: 7 }, (_, index) => addLocalDays(week.start, index))
      const coveredDays = new Set<string>()
      for (const settlement of overlappingMonthlySettlements) {
        for (const day of weekDays) {
          if (day >= settlement.period_start && day <= settlement.period_end) {
            coveredDays.add(day)
          }
        }
      }
      const fullyCovered = !exactSettlement &&
        coveredDays.size === weekDays.length
      const partiallyCovered = !exactSettlement &&
        coveredDays.size > 0 &&
        !fullyCovered
      const uncoveredRanges = partiallyCovered
        ? weekDays.reduce<{ start: string; end: string }[]>((ranges, day) => {
            if (coveredDays.has(day)) return ranges
            const previous = ranges.at(-1)
            if (previous && addLocalDays(previous.end, 1) === day) {
              previous.end = day
            } else {
              ranges.push({ start: day, end: day })
            }
            return ranges
          }, [])
        : []
      const salary = (partiallyCovered ? uncoveredRanges : [week]).reduce(
        (sum, range) => sum + prorateSalaryForWeek(
          driver.monthly_salary,
          driver.start_date,
          driver.end_date,
          range
        ).amount,
        0
      )
      const incentiveResult = partiallyCovered
        ? { incentive: 0, dailyIncentives: [] as DailyIncentiveDay[] }
        : calculateWeeklyIncentiveWithDailyRule(
          incomes,
          driver.car_id,
          driver.incentive_target,
          driver.incentive_base,
          driver.incentive_step,
          driver.incentive_slab,
          {
            start: week.start < driver.start_date ? driver.start_date : week.start,
            end: driver.end_date && driver.end_date < week.end ? driver.end_date : week.end,
          },
          driver.daily_incentive_from,
          driver.daily_incentive_slabs ?? [],
          manualIncentives
        )
      const incentive = incentiveResult.incentive
      const advance = expenses
        .filter((expense) => isDriverPaidExpense(expense, driver) && (partiallyCovered
          ? uncoveredRanges.some((range) => expense.date >= range.start && expense.date <= range.end)
          : expense.date >= week.start && expense.date <= week.end))
        .reduce((sum, expense) => sum + expense.amount, 0)
      const basePayable = fullyCovered ? 0 : salary + incentive - advance
      const coverage = exactSettlement
        ? 'weekly'
        : fullyCovered
          ? 'monthly'
          : partiallyCovered
            ? 'partial'
            : 'none'
      const row: WeeklySettlementRow = {
        weekStart: week.start,
        weekEnd: week.end,
        salary,
        incentive,
        advance,
        basePayable,
        carryForward: fullyCovered ? 0 : carryForward,
        netPayable: fullyCovered ? 0 : basePayable + carryForward,
        projected: week.end > asOfDate,
        settlement: exactSettlement,
        coveringSettlement,
        coveringPeriodStart: overlappingMonthlySettlements.length > 0
          ? overlappingMonthlySettlements.reduce(
            (start, settlement) => settlement.period_start < start ? settlement.period_start : start,
            overlappingMonthlySettlements[0].period_start
          )
          : undefined,
        coveringPeriodEnd: overlappingMonthlySettlements.length > 0
          ? overlappingMonthlySettlements.reduce(
            (end, settlement) => settlement.period_end > end ? settlement.period_end : end,
            overlappingMonthlySettlements[0].period_end
          )
          : undefined,
        coverage,
        settleable: !exactSettlement && overlappingMonthlySettlements.length === 0 && week.end <= asOfDate,
        dailyIncentives: incentiveResult.dailyIncentives,
      }
      carryForward = fullyCovered
        ? 0
        : getSettlementCarryForward(row.netPayable, exactSettlement?.amount)
      return row
    })
}

export interface DailySettlementDay {
  date: string
  revenue: number
  salary: number
  incentive: number
  incentiveSource: DailyIncentiveDay['source'] | null
  advance: number
  dayNet: number
  running: number
}

export function deriveDailySettlementDays(
  driver: Pick<WeeklyDriverProfile, 'id' | 'name' | 'start_date' | 'end_date' | 'monthly_salary' | 'car_id'>,
  week: Pick<WeeklySettlementRow, 'weekStart' | 'weekEnd' | 'carryForward' | 'dailyIncentives'>,
  incomes: { date: string; amount: number; car_id: number | null }[],
  expenses: { date: string; amount: number; category: string; driver_profile_id?: number | null; note?: string | null }[]
): DailySettlementDay[] {
  const incentiveByDate = new Map(week.dailyIncentives.map((day) => [day.date, day]))
  const days: DailySettlementDay[] = []
  let running = week.carryForward
  for (let date = week.weekStart; date <= week.weekEnd; date = addLocalDays(date, 1)) {
    if (date < driver.start_date || (driver.end_date && date > driver.end_date)) continue
    const [year, month] = date.split('-').map(Number)
    const salary = driver.monthly_salary / lastDayOfMonth(year, month)
    const revenue = driver.car_id
      ? incomes
        .filter((income) => income.car_id === driver.car_id && income.date === date)
        .reduce((sum, income) => sum + income.amount, 0)
      : 0
    const incentiveDay = incentiveByDate.get(date)
    const incentive = incentiveDay?.incentive ?? 0
    const advance = expenses
      .filter((expense) => expense.date === date && isDriverPaidExpense(expense, driver))
      .reduce((sum, expense) => sum + expense.amount, 0)
    const dayNet = salary + incentive - advance
    running += dayNet
    days.push({
      date,
      revenue,
      salary,
      incentive,
      incentiveSource: incentiveDay && incentive > 0 ? incentiveDay.source : null,
      advance,
      dayNet,
      running,
    })
  }
  return days
}

export interface WeekIncentive {
  weekNum: number
  weekStart: string
  weekEnd: string
  revenue: number
  target: number
  incentive: number
  hit: boolean
  dailyIncentives?: DailyIncentiveDay[]
}

export function calculateWeeklyIncentiveForRange(
  incomes: { date: string; amount: number; car_id: number | null }[],
  carId: number | null,
  incentiveTarget: number,
  incentiveBase: number,
  incentiveStep: number,
  incentiveSlab: number,
  week: WeekRange,
  weekNum = 1
): WeekIncentive {
  const weeklyTarget = incentiveTarget / 4
  const revenue = carId
    ? incomes
      .filter((income) => income.car_id === carId && income.date >= week.start && income.date <= week.end)
      .reduce((sum, income) => sum + income.amount, 0)
    : 0
  const hit = revenue >= weeklyTarget && weeklyTarget > 0
  const incentive = !hit
    ? 0
    : incentiveSlab > 0
      ? incentiveBase + Math.floor((revenue - weeklyTarget) / incentiveSlab) * incentiveStep
      : incentiveBase
  return { weekNum, weekStart: week.start, weekEnd: week.end, revenue, target: weeklyTarget, incentive, hit }
}

export function calculateWeeklyIncentives(
  incomes: { date: string; amount: number; car_id: number | null }[],
  carId: number | null,
  incentiveTarget: number,
  incentiveBase: number,
  incentiveStep: number,
  incentiveSlab: number,
  year: number,
  month: number,
  dailyIncentiveFrom?: string | null,
  dailyIncentiveSlabs: DailyIncentiveSlab[] = [],
  manualIncentives: { date: string; amount: number }[] = [],
  employmentStart?: string | null,
  employmentEnd?: string | null
): { weeks: WeekIncentive[]; totalIncentive: number } {
  if (!carId || (!dailyIncentiveFrom && incentiveTarget <= 0)) return { weeks: [], totalIncentive: 0 }
  const weeks = getWeeksForMonth(`${year}-${String(month).padStart(2, '0')}`)
    .map((week, index) => {
      const rangeStart = employmentStart && employmentStart > week.start ? employmentStart : week.start
      const rangeEnd = employmentEnd && employmentEnd < week.end ? employmentEnd : week.end
      if (rangeStart > rangeEnd) {
        return {
          weekNum: index + 1,
          weekStart: week.start,
          weekEnd: week.end,
          revenue: 0,
          target: incentiveTarget / 4,
          incentive: 0,
          hit: false,
          dailyIncentives: [],
        }
      }
      const range = { start: rangeStart, end: rangeEnd }
      const result = calculateWeeklyIncentiveWithDailyRule(
        incomes,
        carId,
        incentiveTarget,
        incentiveBase,
        incentiveStep,
        incentiveSlab,
        range,
        dailyIncentiveFrom,
        dailyIncentiveSlabs,
        manualIncentives
      )
      const revenue = incomes
        .filter((income) => income.car_id === carId && income.date >= rangeStart && income.date <= rangeEnd)
        .reduce((sum, income) => sum + income.amount, 0)
      return {
        weekNum: index + 1,
        weekStart: week.start,
        weekEnd: week.end,
        revenue,
        target: incentiveTarget / 4,
        incentive: result.incentive,
        hit: result.incentive > 0,
        dailyIncentives: result.dailyIncentives,
      }
    })
  const totalIncentive = weeks.reduce((sum, week) => sum + week.incentive, 0)
  return { weeks, totalIncentive }
}

export function calculateMonthlyIncentiveAccrual(
  driver: WeeklyDriverProfile,
  incomes: { date: string; amount: number; car_id: number | null }[],
  year: number,
  month: number,
  manualIncentives: { date: string; amount: number }[] = [],
  asOfDate?: string
): number {
  if (isRentalDriver(driver)) return 0
  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`
  const monthStart = `${monthPrefix}-01`
  const monthEnd = `${monthPrefix}-${String(lastDayOfMonth(year, month)).padStart(2, '0')}`
  const rangeStart = driver.start_date > monthStart ? driver.start_date : monthStart
  const requestedEnd = asOfDate && asOfDate < monthEnd ? asOfDate : monthEnd
  const rangeEnd = driver.end_date && driver.end_date < requestedEnd ? driver.end_date : requestedEnd
  if (rangeStart > rangeEnd) return 0

  let total: number
  const cutoff = driver.daily_incentive_from
  if (cutoff && cutoff <= rangeEnd) {
    const dailyStart = rangeStart > cutoff ? rangeStart : cutoff
    const dailyManual = manualIncentives.filter(
      (entry) => entry.date >= dailyStart && entry.date <= rangeEnd
    )
    const daily = calculateDailyIncentivesForRange(
      incomes,
      driver.car_id,
      driver.daily_incentive_slabs ?? [],
      dailyStart,
      rangeEnd,
      dailyManual
    )
    const preCutoffManual = manualIncentives
      .filter((entry) => entry.date >= rangeStart && entry.date < dailyStart)
      .reduce((sum, entry) => sum + entry.amount, 0)
    total = preCutoffManual + daily.totalIncentive
  } else {
    total = calculateWeeklyIncentives(
      incomes,
      driver.car_id,
      driver.incentive_target,
      driver.incentive_base,
      driver.incentive_step,
      driver.incentive_slab,
      year,
      month,
      driver.daily_incentive_from,
      driver.daily_incentive_slabs ?? [],
      manualIncentives,
      driver.start_date,
      driver.end_date
    ).totalIncentive
  }
  return Math.round(total * 100) / 100
}

export interface RecurringTemplate {
  date?: string
  category: string
  amount: number
  note: string
  car_id: number | null
}

export function getRecurringTemplates(rows: RecurringTemplate[]): RecurringTemplate[] {
  const templates = new Map<string, RecurringTemplate>()
  for (const row of rows) {
    const key = `${row.category}|${row.car_id ?? 'none'}`
    templates.set(key, row)
  }
  return [...templates.values()]
}

export function getRecurringRowsToAdd(
  templates: RecurringTemplate[],
  currentMonthRows: RecurringTemplate[],
  firstOfMonth: string
): RecurringTemplate[] {
  const existing = new Set(currentMonthRows.map((row) => `${row.category}|${row.car_id ?? 'none'}`))
  return getRecurringTemplates(templates)
    .filter((row) => !existing.has(`${row.category}|${row.car_id ?? 'none'}`))
    .map((row) => ({ ...row, date: firstOfMonth }))
}

export function getWeekBalanceAsOf(
  row: Pick<WeeklySettlementRow, 'weekEnd' | 'netPayable' | 'carryForward' | 'settlement'>,
  days: DailySettlementDay[],
  asOfDate: string
): number {
  const due = row.weekEnd <= asOfDate
    ? row.netPayable
    : days.filter((day) => day.date <= asOfDate).at(-1)?.running ?? row.carryForward
  return due - (row.settlement?.amount ?? 0)
}

export interface RentalDriverProfile {
  id: number
  name: string
  start_date: string
  end_date: string | null
  daily_rent: number
  security_deposit?: number
  car_id: number | null
}

export interface RentalDayOverrideLike {
  driver_profile_id: number
  date: string
  reason: 'service' | 'off_day' | 'waived'
  note?: string | null
}

export type RentalDayStatus = 'paid' | 'partial' | 'unpaid' | 'waived'

export interface RentalLedgerDay {
  date: string
  expected: number
  paid: number
  dayDue: number
  runningDue: number
  status: RentalDayStatus
  override?: RentalDayOverrideLike
}

export interface RentalLedgerSummary {
  days: RentalLedgerDay[]
  totalExpected: number
  totalPaid: number
  totalDue: number
  periodExpected: number
  periodPaid: number
  periodDue: number
  paidDays: number
  partialDays: number
  unpaidDays: number
  waivedDays: number
  chargeableDays: number
}

export function deriveRentalLedger(
  driver: RentalDriverProfile,
  incomes: { date: string; amount: number; platform: string; car_id: number | null }[],
  overrides: RentalDayOverrideLike[],
  asOfDate: string,
  rangeStart?: string,
  rangeEnd?: string
): RentalLedgerSummary {
  const effectiveEnd = driver.end_date && driver.end_date < asOfDate ? driver.end_date : asOfDate
  if (driver.start_date > effectiveEnd) {
    return {
      days: [],
      totalExpected: 0,
      totalPaid: 0,
      totalDue: 0,
      periodExpected: 0,
      periodPaid: 0,
      periodDue: 0,
      paidDays: 0,
      partialDays: 0,
      unpaidDays: 0,
      waivedDays: 0,
      chargeableDays: 0,
    }
  }

  const overrideByDate = new Map<string, RentalDayOverrideLike>()
  for (const override of overrides) {
    if (override.driver_profile_id === driver.id) {
      overrideByDate.set(override.date, override)
    }
  }

  const paidByDate = new Map<string, number>()
  for (const income of incomes) {
    if (income.platform !== 'rental') continue
    if (income.date < driver.start_date || income.date > effectiveEnd) continue
    if (driver.car_id !== null && income.car_id !== null && income.car_id !== driver.car_id) continue
    paidByDate.set(income.date, (paidByDate.get(income.date) ?? 0) + income.amount)
  }

  const allDays: RentalLedgerDay[] = []
  let runningDue = 0
  let totalExpected = 0
  let totalPaid = 0

  for (let date = driver.start_date; date <= effectiveEnd; date = addLocalDays(date, 1)) {
    const override = overrideByDate.get(date)
    const expected = override ? 0 : driver.daily_rent
    const paid = Math.round((paidByDate.get(date) ?? 0) * 100) / 100
    const dayDue = Math.round((expected - paid) * 100) / 100
    runningDue = Math.round((runningDue + dayDue) * 100) / 100
    totalExpected = Math.round((totalExpected + expected) * 100) / 100
    totalPaid = Math.round((totalPaid + paid) * 100) / 100

    let status: RentalDayStatus
    if (override && paid === 0) {
      status = 'waived'
    } else if (paid >= expected && expected > 0) {
      status = 'paid'
    } else if (paid > 0) {
      status = expected === 0 ? 'paid' : 'partial'
    } else {
      status = 'unpaid'
    }

    allDays.push({
      date,
      expected,
      paid,
      dayDue,
      runningDue,
      status,
      override,
    })
  }

  const days = allDays.filter((day) => (
    (!rangeStart || day.date >= rangeStart) &&
    (!rangeEnd || day.date <= rangeEnd)
  ))

  const periodExpected = Math.round(days.reduce((sum, day) => sum + day.expected, 0) * 100) / 100
  const periodPaid = Math.round(days.reduce((sum, day) => sum + day.paid, 0) * 100) / 100
  const periodDue = Math.round((periodExpected - periodPaid) * 100) / 100

  return {
    days,
    totalExpected,
    totalPaid,
    totalDue: runningDue,
    periodExpected,
    periodPaid,
    periodDue,
    paidDays: days.filter((day) => day.status === 'paid').length,
    partialDays: days.filter((day) => day.status === 'partial').length,
    unpaidDays: days.filter((day) => day.status === 'unpaid').length,
    waivedDays: days.filter((day) => day.status === 'waived').length,
    chargeableDays: days.filter((day) => day.expected > 0).length,
  }
}
