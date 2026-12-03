import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import api from "../api/axiosClient";
import Header from "../components/Header";
import { getCurrentUser } from "../utils/auth";

function useQuery() {
  const { search } = useLocation();
  return useMemo(() => new URLSearchParams(search), [search]);
}

function clampInt(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  const i = Math.floor(n);
  return Math.max(min, Math.min(i, max));
}

function hhmmFromIso(iso) {
  const d = new Date(iso);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export default function UserNewReservation() {
  const user = getCurrentUser();
  const navigate = useNavigate();
  const query = useQuery();

  const editId = query.get("edit");
  const isEditMode = Boolean(editId);

  const [spaces, setSpaces] = useState([]);
  const [loadingSpaces, setLoadingSpaces] = useState(true);
  const [loadingReservation, setLoadingReservation] = useState(false);
  const [saving, setSaving] = useState(false);

  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const [form, setForm] = useState({
    spaceId: "",
    date: "",
    startTime: "09:00",
    endTime: "11:00",
    attendees: 1,
  });

  async function fetchSpacesSmart() {
    // Intento 1: /spaces/active
    try {
      const r1 = await api.get("/spaces/active");
      if (Array.isArray(r1.data)) return r1.data;
    } catch (e) {
        const status = e?.response?.status;
        const data = e?.response?.data;

        console.error("RESERVATION ERROR STATUS:", status);
        console.error("RESERVATION ERROR DATA:", JSON.stringify(data, null, 2));
        setError(
          data?.message ||
          data?.error ||
          JSON.stringify(data) ||
          e?.message ||
          "Unknown error"
        );

    }

    // Intento 2: /spaces
    const r2 = await api.get("/spaces");
    return Array.isArray(r2.data) ? r2.data : [];
  }

  // ----------------------- Load Spaces -----------------------
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        setLoadingSpaces(true);
        setError("");
        const list = await fetchSpacesSmart();
        if (!mounted) return;
        // Solo activos si el backend devuelve "active"
        const filtered = list.filter((s) => s?.active !== false);
        setSpaces(filtered);
      } catch (e) {
        console.error(e);
        if (!mounted) return;
        setError(e?.response?.data?.message || "Error al cargar espacios");
      } finally {
        if (mounted) setLoadingSpaces(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // ----------------------- Derived Space -----------------------
  const selectedSpace = useMemo(
    () => spaces.find((s) => String(s.id) === String(form.spaceId)),
    [spaces, form.spaceId]
  );

  const capacity = Number(selectedSpace?.capacity || 1);
  const canEditAttendees = capacity > 1;

  // Normaliza attendees cuando cambia el space
  useEffect(() => {
    if (!form.spaceId) return;
    setForm((prev) => {
      const sp = spaces.find((s) => String(s.id) === String(prev.spaceId));
      const cap = Number(sp?.capacity || 1);

      if (cap <= 1) return { ...prev, attendees: 1 };

      const current = Number(prev.attendees || 1);
      return { ...prev, attendees: clampInt(current, 1, cap) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.spaceId, spaces.length]);

  // ----------------------- Load Reservation in Edit Mode -----------------------
  useEffect(() => {
    let mounted = true;
    if (!isEditMode) return;

    (async () => {
      try {
        setLoadingReservation(true);
        setError("");
        setSuccessMsg("");

        const res = await api.get(`/reservations/${editId}`);
        const r = res.data;

        if (!mounted) return;

        setForm({
          spaceId: String(r.spaceId),
          date: String(r.date).slice(0, 10),
          startTime: hhmmFromIso(r.startTime),
          endTime: hhmmFromIso(r.endTime),
          attendees: Number(r.attendees || 1),
        });
      } catch (e) {
        console.error(e);
        if (!mounted) return;
        setError(e?.response?.data?.message || "Error al cargar la reserva");
      } finally {
        if (mounted) setLoadingReservation(false);
      }
    })();

    return () => {
      mounted = false;
    };
  }, [isEditMode, editId]);

  // ----------------------- Handlers -----------------------
  function handleChange(e) {
    const { name, value } = e.target;

    if (name === "spaceId") {
      const sp = spaces.find((s) => String(s.id) === String(value));
      const cap = Number(sp?.capacity || 1);

      setForm((prev) => {
        const current = Number(prev.attendees || 1);
        const clamped = clampInt(current, 1, cap);
        return {
          ...prev,
          spaceId: value,
          attendees: cap > 1 ? clamped : 1,
        };
      });
      return;
    }

    if (name === "attendees") {
      const capLocal = Number(selectedSpace?.capacity || 1);
      setForm((prev) => ({
        ...prev,
        attendees: clampInt(value, 1, capLocal),
      }));
      return;
    }

    setForm((prev) => ({ ...prev, [name]: value }));
  }

async function handleSubmit(e) {
  e.preventDefault();
  setSaving(true);
  setError("");
  setSuccessMsg("");

  try {
    // ✅ Sanitización fuerte
    const safeDateStr = String(form.date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(safeDateStr)) {
      throw new Error("Invalid date. Expected YYYY-MM-DD");
    }

    const safeStart = String(form.startTime || "").trim();
    const safeEnd = String(form.endTime || "").trim();

    if (!/^\d{2}:\d{2}$/.test(safeStart) || !/^\d{2}:\d{2}$/.test(safeEnd)) {
      throw new Error("Invalid time. Expected HH:MM (24h)");
    }

    const payload = {
      spaceId: Number(form.spaceId),
      date: safeDateStr,
      startTime: safeStart,
      endTime: safeEnd,
      attendees: Number(form.attendees || 1),
    };

    // ✅ Debug: esto es CLAVE
    console.log("POST /reservations payload =>", payload);

    if (!payload.spaceId || Number.isNaN(payload.spaceId)) {
      throw new Error("Invalid spaceId");
    }

    if (isEditMode) {
      await api.put(`/reservations/${editId}`, payload);
      setSuccessMsg("Booking updated successfully.");
    } else {
      await api.post("/reservations", payload);
      setSuccessMsg("Booking created successfully.");
    }

    setTimeout(() => navigate("/user/DashboardUser"), 400);
  } catch (e) {
    // ✅ Mostrar SIEMPRE el body real del backend
    const status = e?.response?.status;
    const data = e?.response?.data;

    console.error("RESERVATION ERROR =>", { status, data, raw: e });

    const msg =
      data?.message ||
      data?.error ||
      (typeof data === "string" ? data : null) ||
      e?.message ||
      `Error creating reservation (HTTP ${status || "?"})`;

    setError(msg);
  } finally {
    setSaving(false);
  }
}

  const pageTitle = isEditMode ? "Detalles de la Reserva" : "Nueva Reserva";
  const primaryCta = isEditMode ? "Actualizar Reserva" : "Crear Reserva";

  const isBusy = loadingSpaces || loadingReservation;

  return (
    <div>
      <Header user={user} />

      <div className="page-container">
        <div className="user-dashboard__top" style={{ marginBottom: 16 }}>
          <div>
            <h1 className="user-dashboard__title">{pageTitle}</h1>
            <div className="user-dashboard__subtitle">
              {isEditMode
                ? "Review and update your booking."
                : "Fill in the details to create a new booking."}
            </div>
          </div>

          <button type="button" className="btn-secondary" onClick={() => navigate(-1)}>
            Cancel
          </button>
        </div>

        {error ? (
          <div className="form-error" style={{ marginBottom: 12 }}>
            {error}
          </div>
        ) : null}

        {successMsg ? (
          <div
            style={{
              marginBottom: 12,
              padding: 12,
              border: "1px solid #bbf7d0",
              background: "#f0fdf4",
              borderRadius: 12,
            }}
          >
            {successMsg}
          </div>
        ) : null}

        {isBusy ? (
          <div style={{ padding: 16 }}>Loading...</div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="card"
            style={{ padding: 16, borderRadius: 14 }}
          >
            {/* Space */}
            <div className="form-group">
              <label>Space</label>
              <select
                name="spaceId"
                value={form.spaceId}
                onChange={handleChange}
                required
                style={{
                  width: "100%",
                  height: 42,
                  borderRadius: 10,
                  border: "1px solid #d1d5db",
                  padding: "0 12px",
                }}
              >
                <option value="">Select a space</option>
                {spaces.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} (cap: {s.capacity ?? 1})
                  </option>
                ))}
              </select>

              {selectedSpace ? (
                <div
                  style={{
                    marginTop: 10,
                    padding: 12,
                    border: "1px solid #e5e7eb",
                    borderRadius: 12,
                  }}
                >
                  <div style={{ fontWeight: 900 }}>{selectedSpace.name}</div>
                  <div style={{ marginTop: 4, color: "#6b7280", fontSize: 13 }}>
                    Capacity: {capacity}
                  </div>
                  {selectedSpace.description ? (
                    <div style={{ marginTop: 8, color: "#374151", fontSize: 13 }}>
                      {selectedSpace.description}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Date */}
            <div className="form-group">
              <label>Date</label>
              <input
                type="date"
                name="date"
                value={form.date}
                onChange={handleChange}
                required
                style={{
                  width: "100%",
                  height: 42,
                  borderRadius: 10,
                  border: "1px solid #d1d5db",
                  padding: "0 12px",
                }}
              />
            </div>

            {/* Time */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div className="form-group">
                <label>Start Time</label>
                <input
                  type="time"
                  name="startTime"
                  value={form.startTime}
                  onChange={handleChange}
                  required
                  style={{
                    width: "100%",
                    height: 42,
                    borderRadius: 10,
                    border: "1px solid #d1d5db",
                    padding: "0 12px",
                  }}
                />
              </div>

              <div className="form-group">
                <label>End Time</label>
                <input
                  type="time"
                  name="endTime"
                  value={form.endTime}
                  onChange={handleChange}
                  required
                  style={{
                    width: "100%",
                    height: 42,
                    borderRadius: 10,
                    border: "1px solid #d1d5db",
                    padding: "0 12px",
                  }}
                />
              </div>
            </div>

            {/* Attendees */}
            <div className="form-group">
              <label>Number of Attendees</label>
              <input
                type="number"
                name="attendees"
                value={form.attendees}
                min={1}
                max={capacity}
                disabled={!form.spaceId || !canEditAttendees}
                onChange={handleChange}
                style={{
                  width: "100%",
                  height: 42,
                  borderRadius: 10,
                  border: "1px solid #d1d5db",
                  padding: "0 12px",
                  background: !canEditAttendees ? "#f3f4f6" : "white",
                }}
              />
              <div style={{ marginTop: 6, fontSize: 12, color: "#6b7280" }}>
                {!form.spaceId
                  ? "Select a space to set capacity."
                  : canEditAttendees
                    ? `Max allowed: ${capacity}`
                    : "This space allows only 1 attendee."}
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 14 }}>
              <button type="button" className="btn-secondary" onClick={() => navigate(-1)}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={saving}>
                {saving ? "Saving..." : primaryCta}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
