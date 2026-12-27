import { useEffect, useMemo, useRef, useState, type ComponentType, type Ref } from "react";
import { StyleSheet, View } from "react-native";
import { WebView as RNWebView } from "react-native-webview";

interface WebViewHandle {
  injectJavaScript: (script: string) => void;
}

  const WebView = RNWebView as unknown as ComponentType<{
  ref?: Ref<WebViewHandle>;
  source: { html: string; baseUrl?: string };
  applicationNameForUserAgent?: string;
  originWhitelist?: string[];
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  scrollEnabled?: boolean;
  style?: object;
  onLoadEnd?: () => void;
}>;

import { apiGet } from "@/lib/api";

export interface CustomerLiveMapProps {
  orderStatus: string;
  driverAssigned: boolean;
  driverArrivedAt?: string | null;
  restaurant: { name: string; lat: number; lng: number };
  customer: { address: string; lat: number; lng: number };
  driverLocation: {
    lat: number;
    lng: number;
    heading: number | null;
    updated_at: string | null;
    is_stale: boolean;
  } | null;
}

interface RouteState {
  distanceMeters: number;
  etaMinutes: number;
  coordinates: Array<[number, number]>;
}

const POST_PICKUP_STATUSES = new Set(["QR_SCANNED_PAID", "OUT_FOR_DELIVERY"]);
const CITY_SPEED_MPS = 22_000 / 3_600;
const ROUTE_REFRESH_MIN_DISTANCE_M = 150;
const ROUTE_REFRESH_MIN_INTERVAL_MS = 45_000;

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function estimateLocalEta(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): { distanceMeters: number; etaMinutes: number } {
  const distanceMeters = Math.round(
    haversineMeters(fromLat, fromLng, toLat, toLng) * 1.25
  );
  const etaMinutes = Math.max(
    1,
    Math.ceil(distanceMeters / CITY_SPEED_MPS / 60)
  );
  return { distanceMeters, etaMinutes };
}

function buildLeafletHtml(): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body, #map { width: 100%; height: 100%; background: #F4F5F7; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
    @keyframes fdPulse {
      0% { transform: scale(0.75); opacity: 0.85; }
      100% { transform: scale(1.65); opacity: 0; }
    }
    .fd-pulse { animation: fdPulse 1.6s ease-out infinite; }
    .eta-pill {
      position: absolute; top: 10px; left: 10px; z-index: 500;
      display: inline-flex; align-items: center; gap: 6px;
      background: rgba(255,255,255,0.95); border: 1px solid #EAECEF;
      border-radius: 999px; padding: 6px 12px; font-size: 12px; font-weight: 700;
      color: #111827; box-shadow: 0 2px 6px rgba(17,24,39,0.08); max-width: calc(100% - 92px);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .eta-dot { width: 8px; height: 8px; border-radius: 999px; background: #686B78; flex-shrink: 0; }
    .eta-dot.live { background: #00A859; }
    .recenter-btn {
      position: absolute; right: 10px; bottom: 10px; z-index: 500;
      background: #FFFFFF; border: 1px solid #EAECEF; border-radius: 999px;
      padding: 6px 12px; font-size: 11px; font-weight: 700; color: #111827;
      box-shadow: 0 2px 6px rgba(17,24,39,0.1);
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <div class="eta-pill"><span id="etaDot" class="eta-dot"></span><span id="etaText">Preparing your order</span></div>
  <button class="recenter-btn" id="recenterBtn" type="button">Recenter</button>
  <script>
    (function () {
      if (typeof L === 'undefined') {
        document.getElementById('map').innerHTML =
          '<div style="display:flex;align-items:center;justify-content:center;height:100%;padding:16px;text-align:center;color:#686B78;font-size:12px;font-weight:600;">Map unavailable offline — ETA updates will resume when connected.</div>';
        window.__FD_UPDATE_MAP__ = function (s) {
          var txt = document.getElementById('etaText');
          if (txt && s && s.pillText) txt.textContent = s.pillText;
        };
        return;
      }
      var map = L.map('map', { zoomControl: false, attributionControl: true }).setView([16.4971, 80.656], 14);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        subdomains: 'abc',
        maxZoom: 19
      }).addTo(map);

      var restMarker = null;
      var custMarker = null;
      var driverMarker = null;
      var primaryLine = null;
      var secondaryLine = null;
      var animFrame = null;
      var lastDriverPos = null;
      var lastHeading = null;
      var lastBoundsStage = null;
      var latestPoints = [];

      function restIcon() {
        return L.divIcon({
          className: '',
          iconSize: [32, 32],
          iconAnchor: [16, 16],
          html: '<div style="width:32px;height:32px;border-radius:999px;background:#111827;border:2.5px solid #fff;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(17,24,39,.28);"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2"><path d="M3 9l1-5h16l1 5"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9"/></svg></div>'
        });
      }
      function custIcon() {
        return L.divIcon({
          className: '',
          iconSize: [32, 32],
          iconAnchor: [16, 16],
          html: '<div style="width:32px;height:32px;border-radius:999px;background:#00A859;border:2.5px solid #fff;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,168,89,.34);"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/></svg></div>'
        });
      }
      function driverIcon(heading) {
        var hasHeading = typeof heading === 'number' && isFinite(heading) && heading >= 0 && heading <= 360;
        var svg = hasHeading
          ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="#fff" style="transform:rotate(' + Math.round(heading) + 'deg);transition:transform 0.4s ease;"><path d="M12 2L19 21L12 17L5 21L12 2Z"/></svg>'
          : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2"><circle cx="5.5" cy="17.5" r="3"/><circle cx="18.5" cy="17.5" r="3"/><path d="M15 6h-3l-2 6h6l2.5 5.5"/></svg>';
        return L.divIcon({
          className: '',
          iconSize: [40, 40],
          iconAnchor: [20, 20],
          html: '<div style="position:relative;width:40px;height:40px;display:flex;align-items:center;justify-content:center;"><span class="fd-pulse" style="position:absolute;inset:2px;border-radius:999px;background:rgba(0,168,89,.35);"></span><div style="position:relative;width:32px;height:32px;border-radius:999px;background:#00A859;border:2.5px solid #fff;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(0,168,89,.4);">' + svg + '</div></div>'
        });
      }

      function fitBounds() {
        if (latestPoints.length >= 2) {
          map.fitBounds(L.latLngBounds(latestPoints), { padding: [34, 34], maxZoom: 16 });
        }
      }

      document.getElementById('recenterBtn').addEventListener('click', fitBounds);

      window.__FD_UPDATE_MAP__ = function (s) {
        var restPt = [s.restaurant.lat, s.restaurant.lng];
        var custPt = [s.customer.lat, s.customer.lng];

        if (!restMarker) {
          restMarker = L.marker(restPt, { icon: restIcon() }).addTo(map);
        } else {
          restMarker.setLatLng(restPt);
        }
        if (!custMarker) {
          custMarker = L.marker(custPt, { icon: custIcon() }).addTo(map);
        } else {
          custMarker.setLatLng(custPt);
        }

        var showDriver = Boolean(s.driverAssigned && s.driverLocation);
        latestPoints = [restPt, custPt];

        if (showDriver) {
          var dLat = s.driverLocation.lat;
          var dLng = s.driverLocation.lng;
          var dHeading = typeof s.driverLocation.heading === 'number' ? s.driverLocation.heading : null;
          latestPoints.push([dLat, dLng]);

          if (!driverMarker) {
            driverMarker = L.marker([dLat, dLng], { icon: driverIcon(dHeading), zIndexOffset: 500 }).addTo(map);
            lastDriverPos = [dLat, dLng];
            lastHeading = dHeading;
          } else {
            var hChanged = (lastHeading === null) !== (dHeading === null) ||
              (lastHeading !== null && dHeading !== null && Math.abs(lastHeading - dHeading) >= 10);
            if (hChanged) {
              driverMarker.setIcon(driverIcon(dHeading));
              lastHeading = dHeading;
            }
            var start = lastDriverPos || [dLat, dLng];
            if (Math.abs(start[0] - dLat) > 0.00001 || Math.abs(start[1] - dLng) > 0.00001) {
              if (animFrame) cancelAnimationFrame(animFrame);
              var t0 = performance.now();
              var step = function (now) {
                var p = Math.min(1, (now - t0) / 1000);
                var e = 1 - Math.pow(1 - p, 3);
                var curLat = start[0] + (dLat - start[0]) * e;
                var curLng = start[1] + (dLng - start[1]) * e;
                driverMarker.setLatLng([curLat, curLng]);
                lastDriverPos = [curLat, curLng];
                if (p < 1) { animFrame = requestAnimationFrame(step); } else { animFrame = null; }
              };
              animFrame = requestAnimationFrame(step);
            }
          }
        } else if (driverMarker) {
          driverMarker.remove();
          driverMarker = null;
          lastDriverPos = null;
          lastHeading = null;
        }

        if (primaryLine) { primaryLine.remove(); primaryLine = null; }
        if (secondaryLine) { secondaryLine.remove(); secondaryLine = null; }

        if (showDriver) {
          var coords = Array.isArray(s.routeCoords) && s.routeCoords.length >= 2
            ? s.routeCoords
            : [[s.driverLocation.lat, s.driverLocation.lng], s.isPostPickup ? custPt : restPt];
          primaryLine = L.polyline(coords, { color: '#00A859', weight: 4, opacity: 0.92 }).addTo(map);
          if (!s.isPostPickup) {
            secondaryLine = L.polyline([restPt, custPt], { color: '#686B78', weight: 2.5, opacity: 0.6, dashArray: '6 8' }).addTo(map);
          }
        } else {
          secondaryLine = L.polyline([restPt, custPt], { color: '#686B78', weight: 2.5, opacity: 0.55, dashArray: '6 8' }).addTo(map);
        }

        var dot = document.getElementById('etaDot');
        var txt = document.getElementById('etaText');
        txt.textContent = s.pillText || 'Preparing your order';
        if (s.isLive) dot.classList.add('live'); else dot.classList.remove('live');

        if (lastBoundsStage !== s.stageKey) {
          lastBoundsStage = s.stageKey;
          fitBounds();
        }
      };
    })();
  </script>
</body>
</html>`;
}

export function CustomerLiveMap({
  orderStatus,
  driverAssigned,
  driverArrivedAt = null,
  restaurant,
  customer,
  driverLocation,
}: CustomerLiveMapProps) {
  const webViewRef = useRef<WebViewHandle | null>(null);
  const webViewReadyRef = useRef(false);
  const lastRouteStageRef = useRef<string | null>(null);
  const lastRouteFromRef = useRef<[number, number] | null>(null);
  const lastRouteTargetRef = useRef<string | null>(null);
  const lastRouteFetchedAtRef = useRef<number>(0);

  const [route, setRoute] = useState<RouteState | null>(null);
  const [liveEta, setLiveEta] = useState<{
    distanceMeters: number;
    etaMinutes: number;
  } | null>(null);

  const html = useMemo(() => buildLeafletHtml(), []);
  const isPostPickup = POST_PICKUP_STATUSES.has(orderStatus);
  const showDriverPin = Boolean(driverAssigned && driverLocation);

  // Fetch OSRM route only on stage change OR (>150m AND >=45s elapsed)
  useEffect(() => {
    const fromLat =
      showDriverPin && driverLocation ? driverLocation.lat : restaurant.lat;
    const fromLng =
      showDriverPin && driverLocation ? driverLocation.lng : restaurant.lng;
    const toLat =
      showDriverPin && !isPostPickup ? restaurant.lat : customer.lat;
    const toLng =
      showDriverPin && !isPostPickup ? restaurant.lng : customer.lng;
    const stageKey = showDriverPin
      ? isPostPickup
        ? "driver-to-customer"
        : "driver-to-restaurant"
      : "restaurant-to-customer";

    setLiveEta(estimateLocalEta(fromLat, fromLng, toLat, toLng));

    const targetKey = `${toLat},${toLng}`;
    const stageChanged =
      lastRouteStageRef.current !== stageKey ||
      lastRouteTargetRef.current !== targetKey;
    const movedMeters = lastRouteFromRef.current
      ? haversineMeters(
          lastRouteFromRef.current[0],
          lastRouteFromRef.current[1],
          fromLat,
          fromLng
        )
      : Infinity;
    const elapsedMs = Date.now() - lastRouteFetchedAtRef.current;

    if (
      !stageChanged &&
      !(
        movedMeters > ROUTE_REFRESH_MIN_DISTANCE_M &&
        elapsedMs >= ROUTE_REFRESH_MIN_INTERVAL_MS
      )
    ) {
      return;
    }

    lastRouteStageRef.current = stageKey;
    lastRouteFromRef.current = [fromLat, fromLng];
    lastRouteTargetRef.current = targetKey;
    lastRouteFetchedAtRef.current = Date.now();

    let cancelled = false;
    void (async () => {
      try {
        const res = await apiGet<{
          distance_meters: number;
          eta_minutes: number;
          coordinates: Array<[number, number]>;
        }>(
          `/api/routing/directions?fromLat=${encodeURIComponent(
            String(fromLat)
          )}&fromLng=${encodeURIComponent(
            String(fromLng)
          )}&toLat=${encodeURIComponent(
            String(toLat)
          )}&toLng=${encodeURIComponent(String(toLng))}`
        );
        if (cancelled) return;
        setRoute({
          distanceMeters: res.distance_meters,
          etaMinutes: res.eta_minutes,
          coordinates: res.coordinates,
        });
        setLiveEta({
          distanceMeters: res.distance_meters,
          etaMinutes: res.eta_minutes,
        });
      } catch {
        // Keep local Haversine ETA & prior route line
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    showDriverPin,
    driverLocation,
    isPostPickup,
    restaurant.lat,
    restaurant.lng,
    customer.lat,
    customer.lng,
  ]);

  const activeEta = liveEta ?? route;
  let pillText = "Preparing your order";
  if (driverArrivedAt && orderStatus === "OUT_FOR_DELIVERY") {
    pillText = "Rider has arrived at your doorstep!";
  } else if (driverAssigned && !driverLocation) {
    pillText = "Waiting for driver GPS...";
  } else if (driverAssigned && driverLocation) {
    const kmLabel = activeEta
      ? activeEta.distanceMeters < 100
        ? "< 0.1 km"
        : `${(activeEta.distanceMeters / 1000).toFixed(1)} km`
      : null;
    if (orderStatus === "DRIVER_AT_RESTAURANT") {
      pillText = "Partner at restaurant";
    } else if (isPostPickup) {
      pillText = activeEta
        ? `Arriving in ${activeEta.etaMinutes === 1 ? "1 min" : `${activeEta.etaMinutes} mins`} • ${kmLabel}`
        : "Out for delivery";
    } else {
      pillText = activeEta
        ? `Partner heading to restaurant • ${activeEta.etaMinutes === 1 ? "1 min" : `${activeEta.etaMinutes} mins`}`
        : "Partner heading to restaurant";
    }
    if (driverLocation.is_stale) {
      pillText += " • Updating";
    }
  }

  const stageKey = !driverAssigned
    ? "unassigned"
    : isPostPickup
      ? "post"
      : showDriverPin
        ? "pre-gps"
        : "pre-wait";

  const serializedPayload = JSON.stringify({
    restaurant,
    customer,
    driverAssigned,
    driverLocation,
    isPostPickup,
    routeCoords: route?.coordinates ?? null,
    pillText,
    isLive: Boolean(driverLocation && !driverLocation.is_stale),
    stageKey,
  })
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  const payloadRef = useRef<string>(serializedPayload);
  payloadRef.current = serializedPayload;

  const pushStateToWebView = () => {
    if (!webViewReadyRef.current || !webViewRef.current) return;
    webViewRef.current.injectJavaScript(
      `window.__FD_UPDATE_MAP__ && window.__FD_UPDATE_MAP__(${payloadRef.current}); true;`
    );
  };

  useEffect(() => {
    pushStateToWebView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serializedPayload]);

  return (
    <View style={styles.container}>
      <WebView
        ref={webViewRef}
        source={{ html, baseUrl: "https://food-direct-rosy.vercel.app" }}
        applicationNameForUserAgent="FoodDirectApp/1.0"
        originWhitelist={["*"]}
        javaScriptEnabled
        domStorageEnabled
        scrollEnabled={false}
        style={styles.webview}
        onLoadEnd={() => {
          webViewReadyRef.current = true;
          pushStateToWebView();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    height: 260,
    width: "100%",
    borderRadius: 16,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#EAECEF",
    backgroundColor: "#F4F5F7",
  },
  webview: {
    flex: 1,
    backgroundColor: "#F4F5F7",
  },
});
