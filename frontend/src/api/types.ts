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
    parts_ready_rate: number;
    unresolved_backlog: number;
    donor_shortage_job_days: number;
    focus_inventory_value_end: number;
    focus_kits_on_hand_end: number;
  };
  score: number;
  score_breakdown: { freight: number; job_day_cost: number; job_days: number };
  jobs: {
    id: string;
    location: string;
    label: string;
    requested_day: number;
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
  inputs: { delay_days: number; donor_extra_job: boolean; job_day_cost: number; horizon_days: number; demand_extra_jobs: number };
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
  } | null;
  options: OptionResult[];
  ranking: {
    rule: string;
    order: string[];
    recommended: string;
    reason: string;
    pairwise: {
      extra_freight_expedite_vs_transfer: number;
      extra_job_days_avoided: number;
      extra_jobs_ready_earlier: number;
      break_even_job_day_cost: number | null;
    } | null;
  };
}

export interface InterviewRequest {
  delay_days: number;
  donor_extra_job: boolean;
  job_day_cost?: number | null;
  demand_extra_jobs?: number;
}
