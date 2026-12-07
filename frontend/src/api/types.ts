// Typed mirrors of the FastAPI contracts. The backend computes every number;
// the UI only renders what these payloads contain.

export interface RunMeta {
  run_id: string;
  input_hash: string;
  engine_version: string;
  created_at: string;
  kind: string;
}

export interface Envelope<T> {
  run: RunMeta;
  result: T;
}

export interface Location {
  id: string;
  name: string;
  kind: "service_center" | "regional_dc" | "upstream_dc";
  x: number;
  z: number;
  storage_capacity: number;
  description: string;
}

export interface Route {
  id: string;
  source: string;
  destination: string;
  mode: "standard" | "expedite" | "transfer";
  lead_days: number;
  freight_fixed: number;
  freight_per_unit: number;
}

export interface Part {
  id: string;
  name: string;
  unit_cost: number;
  pack_size: number;
  storage_per_unit: number;
  criticality: "high" | "medium" | "low";
  color: string;
}

export interface RequirementSlot {
  slot: string;
  qty: number;
  compatible: Record<string, string[]>;
}

export interface RepairType {
  id: string;
  name: string;
  weight: number;
  vehicle_groups: string[];
  slots: RequirementSlot[];
}

export interface Network {
  locations: Location[];
  routes: Route[];
  parts: Part[];
  vehicle_groups: { id: string; name: string; description: string }[];
  repair_types: RepairType[];
}

export interface NetworkResponse {
  network: Network;
  interview: { focus_location: string; focus_part: string; donor_location: string };
}

export interface FramePart {
  on_hand: number;
  reserved: number;
  inbound: number;
}

export interface FrameLocation {
  parts: Record<string, FramePart>;
  open: number;
  waiting: number;
  ready: number;
  completed: number;
  inventory_value: number;
}

export interface FrameShipment {
  id: string;
  route: string;
  source: string;
  destination: string;
  part: string;
  qty: number;
  dispatch_day: number;
  eta_day: number;
  mode: string;
  delayed: boolean;
}

export interface Frame {
  day: number;
  locations: Record<string, FrameLocation>;
  shipments: FrameShipment[];
  jobs: Record<string, { status: string; ready_day: number | null }>;
  freight_to_date: number;
}

export interface SimEvent {
  day: number;
  kind: string;
  location: string;
  text: string;
  ref: string;
  qty: number;
  part: string;
}

export interface OptionResult {
  id: "wait" | "transfer" | "expedite";
  label: string;
  action: {
    kind: string;
    qty: number;
    freight: number;
    eta_day: number | null;
    source: string | null;
    route: string | null;
    shortfall: number;
    max_qty: number;
    lead_days: number;
    reason: string;
  };
  metrics: {
    freight: number;
    job_days_waiting: number;
    /** null when no jobs are due in the window. */
    parts_ready_rate: number | null;
    unresolved_backlog: number;
    donor_shortage_job_days: number;
    jobs_due: number;
    on_time_jobs: number;
    overdue_at_close: number;
    donor_jobs: number;
    focus_inventory_value_end: number;
    focus_kits_on_hand_end: number;
  };
  score: number;
  score_breakdown: { freight: number; job_day_cost: number; job_days: number; focus_job_days: number; donor_job_days: number; penalty: number };
  by_deadline: { day: number; ready: number; of: number; missing: number; ready_jobs: string[]; missing_jobs: { id: string; ready_day: number | null }[] };
  donor_job_days_added_vs_wait: number;
  donor_jobs_delayed_vs_wait: string[];
  jobs: {
    id: string;
    location: string;
    label: string;
    requested_day: number;
    need_day: number;
    ready_day: number | null;
    completed_day: number | null;
    waiting_days: number;
    reservation: Record<string, number>;
  }[];
  frames: Frame[];
  events: SimEvent[];
  jobs_ready_earlier: string[];
  jobs_ready_earlier_count: number;
  job_days_avoided: number;
  series: SeriesPoint[];
  donor_series: SeriesPoint[];
  markers: Marker[];
  decisions: Decision[];
  score_arithmetic: string;
  incremental_freight_vs_wait: number;
  donor_kits_after_day0: number;
}

export interface SeriesPoint {
  day: number;
  parts_ready: number;
  open: number;
  waiting: number;
  job_days: number;
  freight: number;
  on_hand: number;
  reserved: number;
  inbound: number;
}

export interface Marker {
  day: number;
  kind: "delay" | "dispatch" | "receipt" | "ready";
  location: string;
  text: string;
  qty: number;
}

export interface MenuItem { action: string; feasible: boolean; detail: string; freight: number }

/** One recorded decision. Benchmark policies and interview options share this shape. */
export interface Decision {
  day: number;
  obs: Record<string, number | string | null>;
  menu: MenuItem[];
  chosen: string;
  detail: string;
  reason: string;
  day_cost?: number;
  state?: number[];
  q_values?: Record<string, number>;
}

export interface WindowOutcome { through_day: number; parts_ready_added: number; job_days_added: number; freight_added: number; waiting_at_end: number }

export interface DifferenceDetail {
  day: number;
  a: Decision & { outcome: WindowOutcome; state_at_day: SeriesPoint };
  b: Decision & { outcome: WindowOutcome; state_at_day: SeriesPoint };
  window_days: number;
}

export interface DonorCapacity {
  donor: string;
  part: string;
  unreserved_on_hand: number;
  already_reserved: number;
  committed_qty: number;
  protected_qty: number;
  feasible_qty: number;
  window_end_day: number;
  formula: string;
  commitments: { job_id: string; requested_day: number; qty: number; label: string }[];
}

export interface InterviewResult {
  scenario_id: string;
  scenario_name: string;
  inputs: { delay_days: number; donor_extra_job: boolean; job_day_cost: number; horizon_days: number; demand_extra_jobs: number; transfer_lead_days: number; expedite_lead_days: number };
  snapshot: {
    focus_location: string;
    focus_part: string;
    donor_location: string;
    actuators_on_hand: number;
    kits_on_hand: number;
    focus_jobs: number;
    jobs_parts_ready_day0: number;
    delayed_shipment: { id: string; qty: number; original_eta_day: number; eta_day: number; delay_days: number };
  };
  donor_capacity: DonorCapacity;
  donor_capacity_change: {
    before_qty: number;
    after_qty: number;
    before_committed: number;
    after_committed: number;
    added_job: string;
    added_job_day: number;
    before_recommended: string;
    after_recommended: string;
    before: Record<string, { qty: number; job_days: number; freight: number; score: number; score_arithmetic: string }>;
    before_break_even: number | null;
  } | null;
  options: OptionResult[];
  ranking: {
    rule: string;
    order: string[];
    recommended: string;
    reason: string;
    pairwise: {
      /** The cheaper-freight option expedite is compared against: transfer when feasible, otherwise wait. */
      base: "transfer" | "wait";
      status: "ok" | "no_threshold" | "no_feasible_expedite";
      no_feasible_transfer: boolean;
      extra_freight_expedite_vs_transfer: number;
      extra_job_days_avoided: number;
      extra_jobs_ready_earlier: number;
      break_even_job_day_cost: number | null;
      /** Unrounded break-even, so the UI can set the cost to the exact tie point. */
      break_even_exact: number | null;
    } | null;
    /** Option ids whose scores tie for the lowest; empty when one option is strictly cheapest. */
    tied: string[];
  };
  deadline: { day: number; group: string; group_size: number; basis: string };
  definitions?: Record<string, string>;
}

export interface InterviewRequest {
  delay_days: number;
  donor_extra_job: boolean;
  job_day_cost?: number | null;
  demand_extra_jobs?: number;
  transfer_lead_days?: number | null;
  expedite_lead_days?: number | null;
}

export interface PlanEvaluation {
  samples: number;
  weighted_coverage: number;
  weighted_coverage_p10: number;
  jobs_covered_mean: number;
  jobs_demanded_mean: number;
  by_repair_type: Record<string, number | null>;
}

export interface OpeningPlan {
  status: string;
  coverage_status?: string;
  spend_status?: string;
  fit_objective_weighted_jobs?: number;
  coverage_bound?: number;
  solve_seconds?: number;
  units: Record<string, number>;
  spend: number;
  budget: number;
  budget_used: number;
  storage_used: number;
  storage_capacity: number;
  supply_binding_parts: string[];
  max_complete_kits: Record<string, number>;
  missing_components: { repair_type: string; slot: string; parts: string[]; stranded_parts: string[] }[];
  unpaired_stock_value: number;
  evaluation: PlanEvaluation;
}

export interface PoolingRow {
  part: string;
  name: string;
  criticality: string;
  unit_cost: number;
  uses_per_week: number;
  local_min: number;
  local_max: number;
  local_cost_per_week: number;
  pooled_cost_per_week: number;
  network_safety_stock_local_units: number;
  network_safety_stock_pooled_units: number;
  pooling_safety_stock_saving: number;
  decision: string;
  reason: string;
}

export interface OpeningResult {
  center: string;
  inputs: { budget: number; vehicle_mix: Record<string, number>; horizon_days: number; fit_samples: number; eval_samples: number; seed: number; eval_seed: number; storage_capacity: number };
  demand: { jobs_per_horizon: Record<string, number>; part_units_per_horizon: Record<string, number> };
  plans: { cpsat: OpeningPlan; baseline: OpeningPlan };
  assumptions: string[];
  objective: string;
  pooling: { center: string; assumptions: Record<string, number | string>; parts: PoolingRow[] };
}

export interface DemandResponse {
  center: string;
  jobs_per_28d: Record<string, number>;
  batching: {
    center: string;
    part: string;
    order_rule: string;
    weeks: { week: number; requests: number; consumed: number; unmet: number; ordered: number }[];
    summary: { true_demand_per_week: number; consumption_per_week: number; orders_per_week: number; orders_cv: number; demand_cv: number; unmet_total: number; note: string };
  };
}

export interface ReplenPlan {
  day: number;
  params: { min: number; max: number; mu: number; sigma: number; lead_days: number; z: number; cycle_days: number; pack: number };
  position: { unreserved_on_hand: number; reserved: number; inbound: number; inbound_shipments: { id: string; qty: number; eta_day: number }[]; backorder: number; position: number };
  raw_qty: number;
  qty: number;
  dc_available: number;
  source: string | null;
  route: string | null;
  eta_day: number | null;
  freight: number;
  jobs_at_risk: { job_id: string; requested_day: number; short_by: number }[];
  reason: string;
}

export interface ReplenResult {
  location: string;
  part: string;
  part_name: string;
  policy: string;
  inputs: { demand_multiplier: number; lead_time_days: number; quoted_lead_days: number; horizon_days: number; seed: number };
  planned: ReplenPlan["params"];
  today: ReplenPlan;
  latest: ReplenPlan;
  series: { day: number; unreserved: number; reserved: number; inbound: number; position_before_order: number; min: number; max: number; order_qty: number; receipt_qty: number; waiting_jobs: number; jobs_at_risk: number; demand_units: number }[];
  orders: ReplenPlan[];
  decisions: ReplenPlan[];
  shipments: { id: string; source: string; destination: string; dispatch: number; eta: number; qty: number; part: string; delayed: boolean; mode: string; route: string }[];
  metrics: { jobs: number; job_days_waiting: number; parts_ready_rate: number | null; unresolved_backlog: number; freight: number; avg_on_hand_units: number; avg_on_hand_value: number; orders: number };
  rules: Record<string, string>;
}

export interface Stat { mean: number; sd: number; ci95: number; median: number; p90: number; n?: number; /** 95% interval ends, from unrounded values */ lo?: number | null; hi?: number | null }
export type MetricName = "total_cost" | "job_days" | "parts_ready_rate" | "freight" | "holding_cost" | "avg_inventory_value" | "donor_shortage_job_days" | "unresolved_backlog" | "overdue_at_close" | "ended_with_overdue";
export type PolicyName = "fixed_minmax" | "adaptive_rule" | "rolling_horizon" | "q_learning";

export type DatasetName = "synthetic" | "external";

export interface DatasetBlock {
  scenario_count: number;
  summary: Record<PolicyName, Record<MetricName, Stat>>;
  cost_parts_mean: Record<PolicyName, { waiting: number; freight: number; holding: number; donor: number }>;
  ranking_by_mean_cost: PolicyName[];
  paired_differences: Record<string, Record<MetricName, Stat> & { a_better_cost_share: number; outcomes: PairOutcomes }>;
  service: Record<PolicyName, { jobs: number; jobs_due: number; on_time_jobs: number; scenarios_with_jobs_due: number; scenarios_ending_overdue: number; pooled_on_time_rate: number | null }>;
  ci_method: string;
  pair_examples: Record<string, { largest_loss: { seed: number; gap: number } | null; largest_win: { seed: number; gap: number } | null }>;
  by_condition: Record<string, { scenarios: number } & Record<PolicyName, Record<string, number>>>;
  normal_vs_disrupted: Record<string, { scenarios: number } & Record<PolicyName, number | null>>;
  job_day_sensitivity: { job_day_cost: number; mean_cost: Record<PolicyName, number>; ranking: PolicyName[] }[];
  decision_latency: Record<PolicyName, { mean_ms: number; p95_ms: number }>;
  featured_seeds: {
    q_worst_vs_rule: number;
    q_best_vs_rule: number;
    q_worst_vs_rule_gap: number;
    top_policy_worst: { seed: number; policy: PolicyName; versus: PolicyName; cost_gap: number };
  };
  held_out_seed_list: number[];
}

/** Paired keys read "a - b"; a_lower counts scenarios where a cost less. */
export interface PairOutcomes { a_lower: number; tie: number; b_lower: number; scenarios: number; tie_rule: string }

export interface Lifecycle {
  dataset: DatasetName;
  start_kits: Record<string, number>;
  combos: string[];
  scenario_count: number;
  summary: Record<string, Record<"total_cost" | "job_days" | "freight" | "holding_cost" | "parts_ready_rate", Stat>>;
  ranking_by_mean_cost: string[];
  paired_opening_effect: Record<PolicyName, { total_cost: Stat; job_days: Stat }> | null;
}

export interface Provenance {
  source: Record<string, string | string[]> & { name: string; url: string; doi: string; license: string; license_url: string; creators: string[]; version: string; retrieved: string; zip_sha256: string; zip_md5: string; attribution: string };
  validation: Record<string, number | boolean | string | string[] | null>;
  rows_in_source: number;
  date_range: [string, string];
  split: { train_months: [number, number]; train_range: [string, string]; held_out_months: [number, number]; held_out_range: [string, string] };
  selection: { rule: string; series_kept: number; series_dropped_missing: number };
  fields_original: string[];
  fields_generated: string[];
  caveat: string;
  created_at: string;
}

export interface BenchmarkSummary {
  benchmark_id: string;
  q_table_hash: string;
  created_at: string;
  config: {
    eval: { held_out_seed_start: number; scenarios: number; datasets: DatasetName[] };
    train: { train_seed_start: number; train_scenarios: number; episodes: number; alpha: number; gamma: number; epsilon_start: number; epsilon_end: number; rng_seed: number };
    reward_weights: { job_day: number; freight: number; holding_per_kit_day: number; donor_job_day: number };
    horizon_days: number;
    held_out_seeds: [number, number];
    training_seeds: [number, number];
    rolling_horizon: { lookahead_days: number; mean_cost_by_lookahead: Record<string, number>; tuning_seeds: [number, number] };
    setup: string;
  };
  policies: Record<PolicyName, string>;
  dataset: DatasetName;
  available_datasets: DatasetName[];
  result: DatasetBlock;
  lifecycle: Lifecycle | null;
  provenance?: Provenance;
  historical_v1?: { benchmark_id: string; q_table_hash: string; scenario_count: number; mean_total_cost: Record<string, number>; note: string };
  notes: string[];
  eval_seconds: number;
  q_policy: { algorithm: string; reward: string; state: Record<string, string>; actions: string[]; states_visited: number; train_seconds: number; learning_curve: { episode: number; epsilon: number; mean_reward: number }[] };
}

export interface BenchDecision {
  day: number;
  obs: { day: number; unreserved: number; inbound: number; backorder: number; position: number; overdue_jobs: number; days_to_next_receipt: number | null; regime: string; donor_feasible: number; quoted_lead: number; need_before_receipt: number };
  menu: { action: string; feasible: boolean; detail: string; freight: number }[];
  chosen: string;
  detail: string;
  reason: string;
  day_cost: number;
  state?: number[];
  q_values?: Record<string, number>;
}

export interface BenchRow {
  seed: number;
  policy: PolicyName;
  conditions: string[];
  job_days: number;
  parts_ready_rate: number | null;
  freight: number;
  focus_freight?: number;
  kit_days?: number;
  holding_cost?: number;
  jobs?: number;
  jobs_due?: number;
  on_time_jobs?: number;
  overdue_at_close?: number;
  cost_parts?: { waiting: number; freight: number; holding: number; donor: number };
  avg_inventory_value: number;
  donor_shortage_job_days: number;
  unresolved_backlog: number;
  total_cost: number;
  frames?: Frame[];
  decisions?: BenchDecision[];
}

export interface ReplayResponse {
  seed: number;
  spec: { seed: number; spike: [number, number, number] | null; route_delay: [number, number, number] | null; donor_change: [number, number] | null; conditions: string[]; focus_rate: number; dataset?: string; series?: string | null; start_month?: number | null };
  policies: Record<PolicyName, BenchRow>;
}

export interface CompareRun extends Omit<BenchRow, "decisions" | "frames"> {
  frames: Frame[];
  decisions: Decision[];
  events: SimEvent[];
}

export interface CompareResponse {
  seed: number;
  dataset?: string;
  spec: ReplayResponse["spec"];
  a: PolicyName;
  b: PolicyName;
  labels: Record<string, string>;
  runs: Record<string, CompareRun>;
  difference_days: number[];
  first_difference: DifferenceDetail | null;
  decisive_difference: DifferenceDetail | null;
  waiting_divergence_day: number | null;
  details: Record<string, DifferenceDetail>;
  series: { a: SeriesPoint[]; b: SeriesPoint[] };
  markers: { a: Marker[]; b: Marker[] };
  totals: { a: { job_days: number; freight: number; parts_ready: number }; b: { job_days: number; freight: number; parts_ready: number } };
  benchmark_id: string;
  weights: { job_day: number; freight: number; holding_per_kit_day: number; donor_job_day: number };
  horizon_days: number;
}

/* ---------- opening stock, network model (ABC rule versus CP-SAT) ---------- */

export interface NetEvaluation {
  samples: number;
  weighted_coverage: number;
  weighted_coverage_p10: number;
  jobs_covered_mean: number;
  jobs_demanded_mean: number;
  jobs_uncovered_mean: number;
  job_coverage: number;
  critical_coverage: number;
  critical_jobs_mean: number;
  by_center: Record<string, { covered_mean: number; demanded_mean: number; coverage: number }>;
  by_source_mean: Record<string, number>;
  unused_inventory_value_mean: number;
  focus_part_jobs: { center: string; source: string; booking_lead: number; jobs_mean: number }[];
}

export interface NetPlan {
  label: string;
  status: string;
  coverage_status?: string;
  tie_break_status?: string;
  optimality_gap?: number;
  solve_seconds?: number;
  infeasible?: boolean;
  infeasible_reason?: string;
  params?: Record<string, number | string>;
  tuning?: { trials: number; grid: Record<string, (number | string)[]>; fit_weighted_coverage: number; worst_fit_weighted_coverage: number };
  units: Record<string, Record<string, number>>;
  spend: number;
  budget: number;
  budget_used: number;
  storage_used: Record<string, number>;
  storage_capacity: Record<string, number>;
  units_by_part: Record<string, Record<string, number>>;
  supply_binding_parts: string[];
  pooled_value: number;
  evaluation: NetEvaluation;
  fit_evaluation: NetEvaluation;
}

export interface AbcClassRow {
  part: string;
  usage_units: number;
  usage_value: number;
  criticality: string;
  cumulative_share: number;
  abc: "A" | "B" | "C";
  per_center_units: Record<string, number>;
}

export interface OpeningComparison {
  config: Record<string, unknown> & { budget: number; warehouse_lead_days: number; fit_samples: number; eval_samples: number; critical_target: number | null; pool: string; centers: string[]; storage: Record<string, number> };
  sites: string[];
  abc_classes: AbcClassRow[];
  plans: { abc: NetPlan; cpsat: NetPlan };
  difference_cpsat_minus_abc_pp: null | { weighted_coverage: number; job_coverage: number; critical_coverage: number; jobs_uncovered_mean: number; spend: number };
  metric: string;
  operating_rule: string;
  assumptions: string[];
}

export interface OpeningGrid {
  default_key: string;
  budgets: number[];
  leads: number[];
  entries: Record<string, OpeningComparison>;
  historical_single_center: {
    label: string;
    metric: string;
    budget: number;
    cpsat: { spend: number; weighted_coverage: number };
    part_by_part: { spend: number; weighted_coverage: number };
    jobs_demanded_mean: number;
  };
}

/* ---------- replenishment comparison ---------- */

export interface ReplenishmentCompare {
  inputs: { location: string; part: string; demand_multiplier: number; lead_time_days: number | null; horizon_days: number; seed: number };
  runs: { fixed: ReplenResult; adaptive: ReplenResult };
}
