import { FiCalendar, FiClock, FiUser } from "react-icons/fi";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatDateMMM(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
  });
}

function formatTimeHHMM(iso) {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function statusToBadge(status) {
  if (status === "ACTIVE") return { text: "confirmed", cls: "badge badge--confirmed" };
  if (status === "PENDING") return { text: "pending", cls: "badge badge--pending" };
  if (status === "REJECTED") return { text: "rejected", cls: "badge badge--rejected" };
  if (status === "CANCELLED") return { text: "cancelled", cls: "badge badge--cancelled" };
  return { text: String(status || "").toLowerCase(), cls: "badge" };
}

export default function UpcomingBookingItem({ reservation, onViewDetails }) {
  const spaceName = reservation?.space?.name || "Space";
  const badge = statusToBadge(reservation?.status);

  const dateLabel = formatDateMMM(reservation.startTime);
  const timeLabel = `${formatTimeHHMM(reservation.startTime)} - ${formatTimeHHMM(
    reservation.endTime
  )}`;

  const attendees = Number(reservation.attendees || 1);

  return (
    <div className="booking-item">
      <div className="booking-item__left">
        <div className="booking-item__topline">
          <div className="booking-item__name">{spaceName}</div>
          <span className={badge.cls}>{badge.text}</span>
        </div>

        <div className="booking-item__meta">
          <span className="meta-pill">
            <FiCalendar /> {dateLabel}
          </span>
          <span className="meta-pill">
            <FiClock /> {timeLabel}
          </span>
          <span className="meta-pill">
            <FiUser /> {attendees} attendees
          </span>
        </div>
      </div>

      <div className="booking-item__right">
        <button type="button" className="btn-secondary" onClick={onViewDetails}>
          View Details
        </button>
      </div>
    </div>
  );
}
