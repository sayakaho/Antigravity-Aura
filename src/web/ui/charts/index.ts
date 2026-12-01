import { AuraAccountDonutCardElement } from './account-donut-card';
import { AuraDonutChartElement } from './donut-chart';
import { AuraLatencyScatterChartElement } from './latency-scatter-chart';
import { AuraMixEcosystemCardElement } from './mix-ecosystem-card';
import { AuraModelDonutCardElement } from './model-donut-card';
import { AuraProjectDonutCardElement } from './project-donut-card';
import { AuraRequestTrendChartElement } from './request-trend-chart';
import { AuraSpeedTrendChartElement } from './speed-trend-chart';
import { AuraTimelineChartElement } from './timeline-chart';

export { AuraAccountDonutCardElement } from './account-donut-card';
export { AuraDonutChartElement } from './donut-chart';
export { AuraLatencyScatterChartElement } from './latency-scatter-chart';
export { AuraMixEcosystemCardElement } from './mix-ecosystem-card';
export { AuraModelDonutCardElement } from './model-donut-card';
export { AuraProjectDonutCardElement } from './project-donut-card';
export { AuraRequestTrendChartElement } from './request-trend-chart';
export { AuraSpeedTrendChartElement } from './speed-trend-chart';
export { AuraTimelineChartElement } from './timeline-chart';
export type {
  DonutSliceItem,
  TimelineBarItem,
  TimelineDimensionEntry,
  TimelineMetricMode,
  TimelineStackMode
} from './types';

if (!customElements.get('aura-timeline-chart')) {
  customElements.define('aura-timeline-chart', AuraTimelineChartElement);
}
if (!customElements.get('aura-request-trend-chart')) {
  customElements.define('aura-request-trend-chart', AuraRequestTrendChartElement);
}
if (!customElements.get('aura-speed-trend-chart')) {
  customElements.define('aura-speed-trend-chart', AuraSpeedTrendChartElement);
}
if (!customElements.get('aura-latency-scatter-chart')) {
  customElements.define('aura-latency-scatter-chart', AuraLatencyScatterChartElement);
}
if (!customElements.get('aura-donut-chart')) {
  customElements.define('aura-donut-chart', AuraDonutChartElement);
}
if (!customElements.get('aura-model-donut-card')) {
  customElements.define('aura-model-donut-card', AuraModelDonutCardElement);
}
if (!customElements.get('aura-mix-ecosystem-card')) {
  customElements.define('aura-mix-ecosystem-card', AuraMixEcosystemCardElement);
}
if (!customElements.get('aura-account-donut-card')) {
  customElements.define('aura-account-donut-card', AuraAccountDonutCardElement);
}
if (!customElements.get('aura-project-donut-card')) {
  customElements.define('aura-project-donut-card', AuraProjectDonutCardElement);
}
