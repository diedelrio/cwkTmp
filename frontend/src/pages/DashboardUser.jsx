import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "../api/axiosClient";
import Header from "../components/Header";
import { getCurrentUser } from "../utils/auth";
import KpiCard from "../components/KpiCard";
import UpcomingBookingItem from "../components/UpcomingBookingItem";

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
function endOfToday() {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d;
}

export default function DashboardUser() {
  const user = getCurrentUser();
  const navigate = useNavigate();

  const [reservations, setReservations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function fetchReservations() {
    const res = await api.get("/reservations/my");
    setReservations(Array.isArray(res.data) ? res.data : []);
  }

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        setLoading(true);
        setError("");
        await fetchReservations();
      } catch (err) {
        console.error(err);
        if (!mounted) return;
        setError(err?.response?.data?.message || "Error al cargar tus reservas");
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const now = Date.now();

  const totalBookings = reservations.length;

  const upcomingBookings = useMemo(() => {
    return reservations
      .filter((r) => {
        const start = new Date(r.startTime).getTime();
        // upcoming = futuro y no cancelada/rechazada
        return (
          start > now &&
          r.status !== "CANCELLED" &&
          r.status !== "REJECTED"
        );
      })
      .sort((a, b) => new Date(a.startTime) - new Date(b.startTime));
  }, [reservations, now]);

  const upcomingCount = upcomingBookings.length;

  const todayCount = useMemo(() => {
    const s = startOfToday().getTime();
    const e = endOfToday().getTime();
    return reservations.filter((r) => {
      const start = new Date(r.startTime).getTime();
      return (
        start >= s &&
        start <= e &&
        r.status !== "CANCELLED" &&
        r.status !== "REJECTED"
      );
    }).length;
  }, [reservations]);

  const topUpcoming = upcomingBookings.slice(0, 5);

  if (loading) {
    return (
      <div>
        <Header user={user} />
        <div style={{ padding: "2rem 1rem", display: "flex", justifyContent: "center" }}>
          Cargando tu dashboard...
        </div>
      </div>
    );
  }

  return (
    <div>
      <Header user={user} />

      <div className="page-container user-dashboard">
        {/* Header */}
        <div className="user-dashboard__top">
          <div>
            <h1 className="user-dashboard__title">Bienvenido</h1>
            <div className="user-dashboard__subtitle">
              Gestiona tus espacios de trabajo
            </div>
            {error ? <div className="form-error" style={{ marginTop: 10 }}>{error}</div> : null}
          </div>

          <button
            type="button"
            className="btn-primary"
            onClick={() => navigate("/user/reservar")}
          >
            + Nueva Reserva
          </button>
        </div>

        {/* KPIs */}
        <div className="user-dashboard__kpis">
          <KpiCard
            title="Reservas Totales"
            value={totalBookings}
            subtext="Historial de reservas"
            icon="calendar"
          />
          <KpiCard
            title="Próximas"
            value={upcomingCount}
            subtext="Reservas futuras"
            icon="trendUp"
          />
          <KpiCard
            title="Hoy"
            value={todayCount}
            subtext="Reservas de hoy"
            icon="clock"
          />
        </div>

        {/* Upcoming Bookings */}
        <div className="user-dashboard__section">
          <div className="user-dashboard__sectionHead">
            <div>
              <div className="user-dashboard__sectionTitle">Próximas reservas</div>
              <div className="user-dashboard__sectionSubtitle">
                Sus próximas reservas programadas
              </div>
            </div>

            <Link className="user-dashboard__viewAll" to="/user/reservas">
              View All <span aria-hidden="true">→</span>
            </Link>
          </div>

          <div className="user-dashboard__list">
            {topUpcoming.length ? (
              topUpcoming.map((r) => (
                <UpcomingBookingItem
                  key={r.id}
                  reservation={r}
                  onViewDetails={() => navigate(`/user/reservar?edit=${r.id}`)}
                />
              ))
            ) : (
              <div className="user-dashboard__empty">
                De momento no tienes próximas reservas.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
