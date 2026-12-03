import { FiCalendar, FiTrendingUp, FiClock } from "react-icons/fi";

const ICONS = {
  calendar: FiCalendar,
  trendUp: FiTrendingUp,
  clock: FiClock,
};

export default function KpiCard({ title, value, subtext, icon }) {
  const Icon = ICONS[icon] || FiCalendar;

  return (
    <div className="kpi-card">
      <div className="kpi-card__top">
        <div className="kpi-card__title">{title}</div>
        <div className="kpi-card__icon" aria-hidden="true">
          <Icon />
        </div>
      </div>

      <div className="kpi-card__value">{value}</div>
      <div className="kpi-card__sub">{subtext}</div>
    </div>
  );
}
