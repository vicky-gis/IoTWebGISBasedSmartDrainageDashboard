/**
 * Solapur Municipal Corporation (SMC)
 * Smart City Underground Drainage & Worker Safety Web-GIS Dashboard
 * Warm Editorial Layer Catalog, Civic Feature Popups, Live ESP32 Telemetry & Alert History
 */
(function () {
  'use strict';

  // =========================================================================
  // CENTRAL SOLAPUR / SIDDHESHWAR LAKE TARGET FOR LIVE ESP32 NODE ATTACHMENT
  // Programmatically attaches Manhole #01 to the closest point in Top_High_Risk_Manholes.
  // =========================================================================
  var CENTRAL_SOLAPUR_TARGET = [17.6692, 75.8999];

  var LIVE_NODE_ENDPOINT = 'https://iot-webgis-default-rtdb.firebaseio.com/manhole_01.json';
  var ALERT_HISTORY_ENDPOINT = 'https://iot-webgis-default-rtdb.firebaseio.com/manhole_01_alerts.json';
  var LIVE_POLL_INTERVAL_MS = 2000;
  var SIM_TICK_INTERVAL_MS = 6000;

  // Functional Safety Palette (matches dashboard.css & 3-Tier Legend)
  var COLORS = {
    safe: '#15803D',
    warning: '#CA8A04',
    danger: '#DC2626',
    neutral: '#64748B'
  };

  // Application State
  var state = {
    liveNodeCoords: CENTRAL_SOLAPUR_TARGET.slice(),
    liveNodeFeatureId: 'MH-01',
    liveData: null,
    lastUpdatedAt: null,
    isOnline: false,
    simulatedNodes: [],
    activeSimPopup: null,
    upgradedGroups: {},
    accordionStates: {},
    alerts: [],
    alertsLoadedOnce: false,
    isLoadingAlerts: false,
    drawerOpen: false,
    mobileSidebarOpen: false
  };

  // DOM References
  var dom = {
    workspace: document.getElementById('smc-workspace'),
    mapStage: document.getElementById('smc-map-stage'),
    controlColumn: document.getElementById('smc-control-column'),
    columnToggle: document.getElementById('smc-column-toggle'),

    mobileLayersBtn: document.getElementById('smc-mobile-layers-btn'),
    mobileCloseSidebarBtn: document.getElementById('smc-mobile-close-sidebar'),
    mobileBackdrop: document.getElementById('smc-mobile-backdrop'),

    connectionPill: document.getElementById('smc-connection-pill'),
    connectionText: document.getElementById('smc-connection-text'),
    btnLocate: document.getElementById('smc-btn-locate'),
    btnHistory: document.getElementById('smc-btn-history'),
    alertCountBadge: document.getElementById('smc-alert-count-badge'),

    emergencyBanner: document.getElementById('smc-emergency-banner'),
    emergencyText: document.getElementById('smc-emergency-text'),
    btnEmergencyLocate: document.getElementById('smc-btn-emergency-locate'),

    layerCountBadge: document.getElementById('smc-layer-count-badge'),
    layerSearch: document.getElementById('smc-layer-search'),
    catalogAccordions: document.getElementById('smc-catalog-accordions'),
    catalogEmpty: document.getElementById('smc-catalog-empty'),

    historyDrawer: document.getElementById('smc-history-drawer'),
    btnCloseDrawer: document.getElementById('smc-btn-close-drawer'),
    btnRefreshAlerts: document.getElementById('smc-btn-refresh-alerts'),
    btnExportCsv: document.getElementById('smc-btn-export-csv'),
    alertsSummary: document.getElementById('smc-alerts-summary'),
    alertsList: document.getElementById('smc-alerts-list')
  };

  // Leaflet References for Live Node
  var manholeMarker = null;
  var liveHaloRing = null;

  // =========================================================================
  // Utility Helpers
  // =========================================================================
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toFiniteNumber(val, fallback) {
    var n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function clamp(num, min, max) {
    return Math.max(min, Math.min(max, num));
  }

  function getPopupMaxWidth() {
    return window.innerWidth < 768 ? 260 : 320;
  }

  function formatManholeId(props, fallbackIdx) {
    var raw = props && (props.chmb_no || props.chmb_id || props.id || props.OBJECTID);
    if (raw != null && String(raw).trim() !== '') {
      return String(raw).trim().replace(/_/g, '-');
    }
    return 'MH-' + String(fallbackIdx + 1);
  }

  function formatIstDate(date) {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }).format(date);
  }

  function formatIstTime(date) {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    }).format(date);
  }

  function parseTimestampToEpochMs(ts) {
    if (ts == null || ts === '') return null;
    if (typeof ts === 'number' && Number.isFinite(ts)) {
      return ts < 1e12 ? ts * 1000 : ts;
    }
    var str = String(ts).trim();
    if (/^\d+(\.\d+)?$/.test(str)) {
      var num = Number(str);
      return num < 1e12 ? num * 1000 : num;
    }
    var parsed = Date.parse(str);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function resolveZoneInfo(data, isSimulated) {
    var distance = toFiniteNumber(data && data.distance, null);
    var gas = toFiniteNumber(data && data.gas, null);
    var rawStatus = data && data.status ? String(data.status).trim().toUpperCase() : 'UNKNOWN';
    var zone = toFiniteNumber(data && data.zone, null);

    if (zone === null) {
      if ((gas !== null && gas > 1000) || (distance !== null && distance < 20)) {
        zone = 3;
      } else if (distance !== null && distance <= 30) {
        zone = 1;
      } else {
        zone = 0;
      }
    }

    if (zone >= 3) {
      return {
        zone: zone,
        status: rawStatus,
        tier: 'danger',
        badgeClass: 'zone-danger',
        color: COLORS.danger,
        isCritical: true,
        advisory: isSimulated
          ? 'DO NOT ENTER — High Risk'
          : 'DO NOT ENTER — Toxic Gas / Overflow Risk'
      };
    }
    if (zone === 2) {
      return {
        zone: zone,
        status: rawStatus,
        tier: 'danger',
        badgeClass: 'zone-danger',
        color: COLORS.danger,
        isCritical: false,
        advisory: isSimulated
          ? 'DO NOT ENTER — High Risk'
          : 'DO NOT ENTER — Toxic Gas / Overflow Risk'
      };
    }
    if (zone === 1) {
      return {
        zone: zone,
        status: rawStatus,
        tier: 'warning',
        badgeClass: 'zone-warning',
        color: COLORS.warning,
        isCritical: false,
        advisory: isSimulated
          ? 'Caution: Rising Water Level'
          : 'Caution: Rising Level'
      };
    }
    return {
      zone: 0,
      status: rawStatus,
      tier: 'safe',
      badgeClass: 'zone-safe',
      color: COLORS.safe,
      isCritical: false,
      advisory: 'Safe for Inspection'
    };
  }

  function walkSublayers(layerGroup, callback) {
    if (!layerGroup || typeof layerGroup.eachLayer !== 'function') return;
    layerGroup.eachLayer(function (sublayer) {
      if (typeof sublayer.eachLayer === 'function' && !sublayer.feature) {
        walkSublayers(sublayer, callback);
      } else {
        callback(sublayer);
      }
    });
  }

  // =========================================================================
  // Responsive Map Sizing & Pane Z-Index Ordering
  // =========================================================================
  function syncMapSize() {
    if (typeof window.map !== 'undefined' && window.map && typeof window.map.invalidateSize === 'function') {
      window.map.invalidateSize({ animate: false });
    }
  }

  function setupResponsiveMapHandling() {
    var resizeTimer = null;

    syncMapSize();
    window.requestAnimationFrame(syncMapSize);
    setTimeout(syncMapSize, 200);

    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(syncMapSize, 120);
    });

    var mapEl = document.getElementById('map');
    if (mapEl && typeof ResizeObserver === 'function') {
      var observer = new ResizeObserver(function () {
        syncMapSize();
      });
      observer.observe(mapEl);
    }
  }

  function fixMapPaneOrder() {
    if (!window.map || typeof window.map.getPane !== 'function') return;

    var paneZ = {
      pane_Muncipal_Boundary_7_2: 402,
      pane_Ward_2026_5_9: 403,
      pane_Road_2_3: 404,
      pane_Str_Drainage_1_4: 405,
      pane_Sewer_Pipeline_Network_3_5: 406,
      pane_Chamber_Manhole_4_6: 620,
      pane_Critical_Manholes_Solapur_7: 630,
      pane_Top_High_Risk_Manholes_8: 640
    };

    Object.keys(paneZ).forEach(function (paneName) {
      var pane = window.map.getPane(paneName);
      if (pane) {
        pane.style.zIndex = String(paneZ[paneName]);
      }
    });
  }

  // =========================================================================
  // GIS Feature Inspector Card (Popups for Pipelines, Drains, Wards, Roads)
  // =========================================================================
  var FIELD_LABEL_MAP = {
    'Type of Ne': 'Network Type',
    'Length (Mt': 'Length (m)',
    'Internal D': 'Internal Dia (mm)',
    'Pipe Mater': 'Pipe Material',
    'Zone': 'Drainage Zone',
    'Remark (if': 'Remarks',
    'Type of Dr': 'Drainage Type',
    'Classifica': 'Classification',
    'Constructi': 'Construction',
    'Authority': 'Authority',
    'Landmark': 'Landmark',
    'Length(m)': 'Length (m)',
    'Width(m)': 'Width (m)',
    'Prabhag_Na': 'Prabhag Name',
    'Prabhag_No': 'Ward / Prabhag No.',
    'fid': 'Feature ID',
    'OBJECTID': 'Boundary ID',
    'Area': 'Area (sq. km)',
    'Road Type': 'Road Type',
    'Road Numbe': 'Road Number',
    'Road Name': 'Road Name',
    'Pavement T': 'Pavement Type',
    'Traffic': 'Traffic Flow',
    'Remark': 'Remarks',
    'SHAPE_Leng': 'Shape Length (m)'
  };

  function formatPropertyLabel(key) {
    if (FIELD_LABEL_MAP[key]) return FIELD_LABEL_MAP[key];
    return String(key)
      .replace(/_/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  function formatPropertyValue(key, val) {
    if (typeof val === 'number') {
      if (key === 'fid' || Number.isInteger(val)) return String(val);
      return val.toFixed(2);
    }
    return String(val).trim();
  }

  function getCategoryIconSvg(category) {
    if (category === 'Utilities' || category === 'Drainage') {
      return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14h16M4 10h16M10 4v16M14 4v16"></path></svg>';
    }
    if (category === 'Ward Boundary' || category === 'Jurisdiction') {
      return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon></svg>';
    }
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19 8 5m8 14 4-14M12 6v2m0 4v2m0 4v2"></path></svg>';
  }

  function buildFeatureInspectorHtml(meta, feature) {
    var props = (feature && feature.properties) ? feature.properties : {};
    var hasExplicitLength = props['Length(m)'] != null || props['Length (Mt'] != null;

    var rowsHtml = '';
    var keys = Object.keys(props);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var val = props[key];
      if (val === null || val === undefined || String(val).trim() === '') continue;
      if (key === 'SHAPE_Leng' && hasExplicitLength) continue;

      rowsHtml +=
        '<tr>' +
          '<th>' + escapeHtml(formatPropertyLabel(key)) + '</th>' +
          '<td>' + escapeHtml(formatPropertyValue(key, val)) + '</td>' +
        '</tr>';
    }

    if (!rowsHtml) {
      rowsHtml = '<tr><td colspan="2" style="text-align:left;color:#64748b;">No attribute metadata available.</td></tr>';
    }

    return (
      '<div class="smc-feature-popup">' +
        '<div class="smc-popup-header">' +
          '<div class="smc-feature-title-wrap">' +
            '<span class="smc-feature-icon" aria-hidden="true">' + getCategoryIconSvg(meta.category) + '</span>' +
            '<h4 class="smc-popup-title">' + escapeHtml(meta.title) + '</h4>' +
          '</div>' +
          '<span class="smc-feature-cat-pill">' + escapeHtml(meta.category) + '</span>' +
        '</div>' +
        '<table class="smc-feature-table">' +
          '<tbody>' + rowsHtml + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function ensureVectorLayerUpgraded(layerId, layerGroup, meta) {
    if (!layerGroup || state.upgradedGroups[layerId]) return;
    state.upgradedGroups[layerId] = true;

    walkSublayers(layerGroup, function (sublayer) {
      sublayer.unbindPopup();
      sublayer.off('click');
      sublayer.off('popupopen');
    });

    layerGroup.off('click');
    layerGroup.on('click', function (e) {
      if (!window.map || !e || !e.layer || !e.layer.feature) return;
      if (e.originalEvent) {
        L.DomEvent.stopPropagation(e.originalEvent);
      }

      L.popup({
        maxWidth: getPopupMaxWidth(),
        autoPan: true,
        autoPanPadding: [16, 16]
      })
        .setLatLng(e.latlng)
        .setContent(buildFeatureInspectorHtml(meta, e.layer.feature))
        .openOn(window.map);
    });
  }

  // =========================================================================
  // Unified IoT Popup Card (Shared by Live ESP32 & All Simulated Nodes)
  // =========================================================================
  function buildIotPopupHtml(opts) {
    var title = opts.title;
    var isLive = Boolean(opts.isLive);
    var coords = opts.coords;
    var data = opts.data;
    var updatedAt = opts.updatedAt;

    var coordsText = coords
      ? coords[0].toFixed(4) + '° N, ' + coords[1].toFixed(4) + '° E'
      : '--';

    var typePill = isLive
      ? '<span class="smc-node-type-pill is-live">LIVE ESP32</span>'
      : '<span class="smc-node-type-pill is-sim">SIMULATED NODE</span>';

    if (!data) {
      return (
        '<div class="smc-popup">' +
          '<div class="smc-popup-header">' +
            '<div>' +
              '<div class="smc-popup-title-row">' +
                '<h4 class="smc-popup-title">' + escapeHtml(title) + '</h4>' +
                typePill +
              '</div>' +
              '<div class="smc-popup-coords">' + escapeHtml(coordsText) + '</div>' +
            '</div>' +
            '<span class="smc-safety-badge">WAITING</span>' +
          '</div>' +
          '<p style="margin:0 0 10px;font-size:12px;color:#475569;">Connecting to live Firebase telemetry...</p>' +
          '<div class="smc-popup-footer">' +
            '<span class="smc-popup-zone">Safety Zone --</span>' +
            '<button type="button" class="smc-popup-history-btn" id="smc-popup-history-btn">View Alert History &rarr;</button>' +
          '</div>' +
        '</div>'
      );
    }

    var info = resolveZoneInfo(data, !isLive);
    var distVal = toFiniteNumber(data.distance, null);
    var gasVal = toFiniteNumber(data.gas, null);
    var distText = distVal !== null ? distVal.toFixed(1) + ' cm' : '--';
    var gasText = gasVal !== null ? String(Math.round(gasVal)) + ' PPM' : '--';

    var metaRowHtml = isLive
      ? '<div class="smc-popup-meta-row">' +
          '<span>Last Updated</span>' +
          '<span class="smc-popup-meta-val">' + escapeHtml(updatedAt ? formatIstTime(updatedAt) + ' IST' : '--') + '</span>' +
        '</div>'
      : '';

    var footerHtml = isLive
      ? '<span class="smc-popup-zone">Safety Zone ' + escapeHtml(info.zone) + '</span>' +
        '<button type="button" class="smc-popup-history-btn" id="smc-popup-history-btn">View Alert History &rarr;</button>'
      : '<span class="smc-popup-zone">Safety Zone ' + escapeHtml(info.zone) + '</span>' +
        '<span class="smc-popup-zone" style="color:#64748b;">Simulated &bull; 6s</span>';

    return (
      '<div class="smc-popup">' +
        '<div class="smc-popup-header">' +
          '<div>' +
            '<div class="smc-popup-title-row">' +
              '<h4 class="smc-popup-title">' + escapeHtml(title) + '</h4>' +
              typePill +
            '</div>' +
            '<div class="smc-popup-coords">' + escapeHtml(coordsText) + '</div>' +
          '</div>' +
          '<span class="smc-safety-badge ' + info.badgeClass + '">' + escapeHtml(info.status) + '</span>' +
        '</div>' +
        '<div class="smc-popup-grid">' +
          '<div class="smc-popup-cell">' +
            '<div class="smc-popup-cell-label">Water Distance</div>' +
            '<div class="smc-popup-cell-val">' + escapeHtml(distText) + '</div>' +
          '</div>' +
          '<div class="smc-popup-cell">' +
            '<div class="smc-popup-cell-label">Toxic Gas</div>' +
            '<div class="smc-popup-cell-val">' + escapeHtml(gasText) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="smc-popup-advisory ' + info.badgeClass + '">' +
          escapeHtml(info.advisory) +
        '</div>' +
        metaRowHtml +
        '<div class="smc-popup-footer">' +
          footerHtml +
        '</div>' +
      '</div>'
    );
  }

  // =========================================================================
  // Color-Matched Demo Simulation for Non-Live Manholes
  // =========================================================================
  function createColorMatchedReading(index) {
    // Deterministic 70% SAFE (Green) / 20% WARNING (Yellow) / 10% DANGER (Red)
    var bucket = (index * 7 + 3) % 10;

    if (bucket <= 6) {
      var safeDist = 45 + ((index * 23) % 135) + ((index % 5) * 0.2);
      var safeGas = 180 + ((index * 53) % 370);
      return {
        tier: 'safe',
        zone: 0,
        status: 'SAFE',
        distance: Number(clamp(safeDist, 45, 180).toFixed(1)),
        gas: Math.round(clamp(safeGas, 180, 550)),
        minDist: 45,
        maxDist: 180,
        minGas: 180,
        maxGas: 550
      };
    }

    if (bucket <= 8) {
      var warnDist = 21.2 + ((index * 11) % 7) + ((index % 4) * 0.2);
      var warnGas = 550 + ((index * 67) % 300);
      return {
        tier: 'warning',
        zone: 1,
        status: 'WARNING',
        distance: Number(clamp(warnDist, 21, 29).toFixed(1)),
        gas: Math.round(clamp(warnGas, 550, 850)),
        minDist: 21,
        maxDist: 29,
        minGas: 550,
        maxGas: 850
      };
    }

    var isGasHazard = (index % 2 === 0);
    if (isGasHazard) {
      return {
        tier: 'danger',
        zone: 3,
        status: 'CRITICAL',
        distance: Number((22 + ((index * 9) % 35)).toFixed(1)),
        gas: Math.round(clamp(1050 + ((index * 97) % 800), 1050, 1850)),
        minDist: 22,
        maxDist: 65,
        minGas: 1050,
        maxGas: 1850
      };
    }

    return {
      tier: 'danger',
      zone: 2,
      status: 'DANGER',
      distance: Number(clamp(5 + ((index * 3) % 14) + ((index % 3) * 0.3), 5, 19).toFixed(1)),
      gas: Math.round(clamp(620 + ((index * 41) % 320), 580, 950)),
      minDist: 5,
      maxDist: 19,
      minGas: 580,
      maxGas: 950
    };
  }

  function buildSimulatedPopupForNode(node) {
    return buildIotPopupHtml({
      title: node.id,
      isLive: false,
      coords: [node.latlng.lat, node.latlng.lng],
      data: node.reading
    });
  }

  function ensureManholeLayerUpgraded(layerId, layerGroup, markerRadius, excludedLayer, enableTooltips) {
    if (!layerGroup || state.upgradedGroups[layerId]) return;
    state.upgradedGroups[layerId] = true;

    var simIdx = 0;

    walkSublayers(layerGroup, function (sublayer) {
      if (sublayer === excludedLayer || typeof sublayer.getLatLng !== 'function') {
        return;
      }

      // Explicitly strip qgis2web popups & click handlers
      sublayer.unbindPopup();
      sublayer.off('click');
      sublayer.off('popupopen');
      if (typeof sublayer.unbindTooltip === 'function') {
        sublayer.unbindTooltip();
      }

      var nodeId = formatManholeId(sublayer.feature && sublayer.feature.properties, simIdx);
      var reading = createColorMatchedReading(simIdx);
      var info = resolveZoneInfo(reading, true);

      if (typeof sublayer.setStyle === 'function') {
        sublayer.setStyle({
          radius: markerRadius,
          color: '#FFFFFF',
          weight: 1.5,
          opacity: 0.95,
          fillColor: info.color,
          fillOpacity: 0.92
        });
      }

      var nodeRecord = {
        id: nodeId,
        layer: sublayer,
        latlng: sublayer.getLatLng(),
        reading: reading
      };
      sublayer._smcSimNode = nodeRecord;

      if (enableTooltips) {
        sublayer.bindTooltip(nodeId + ' • ' + info.status, {
          direction: 'top',
          offset: [0, -6]
        });
      }

      state.simulatedNodes.push(nodeRecord);
      simIdx++;
    });

    // Single delegated click handler for all simulated markers in this layer group
    layerGroup.off('click');
    layerGroup.on('click', function (e) {
      if (!window.map || !e || !e.layer || !e.layer._smcSimNode) return;
      if (e.originalEvent) {
        L.DomEvent.stopPropagation(e.originalEvent);
      }

      var nodeRecord = e.layer._smcSimNode;
      var popup = L.popup({
        maxWidth: getPopupMaxWidth(),
        autoPan: true,
        autoPanPadding: [16, 16]
      })
        .setLatLng(nodeRecord.latlng)
        .setContent(buildSimulatedPopupForNode(nodeRecord))
        .openOn(window.map);

      state.activeSimPopup = { popup: popup, node: nodeRecord };
      popup.once('remove', function () {
        if (state.activeSimPopup && state.activeSimPopup.popup === popup) {
          state.activeSimPopup = null;
        }
      });
    });
  }

  function tickSimulatedNodes() {
    for (var i = 0; i < state.simulatedNodes.length; i++) {
      var node = state.simulatedNodes[i];
      var r = node.reading;

      var distDelta = (Math.random() - 0.5) * 1.2;
      var gasDelta = Math.round((Math.random() - 0.5) * 20);

      r.distance = Number(clamp(r.distance + distDelta, r.minDist, r.maxDist).toFixed(1));
      r.gas = Math.round(clamp(r.gas + gasDelta, r.minGas, r.maxGas));
    }

    if (state.activeSimPopup && state.activeSimPopup.popup && state.activeSimPopup.popup.isOpen()) {
      state.activeSimPopup.popup.setContent(buildSimulatedPopupForNode(state.activeSimPopup.node));
    }
  }

  // =========================================================================
  // Warm Editorial Layer Catalog, Search, Accordions & Basemaps
  // =========================================================================
  function getCatalogGroups() {
    return [
      {
        id: 'manholes-safety',
        title: 'IoT Manholes & Safety',
        defaultOpen: true,
        type: 'layers',
        icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="3"></circle></svg>',
        items: [
          {
            id: 'top-high-risk',
            label: 'Top High-Risk Manholes',
            tag: 'Live + Sim',
            keywords: 'manhole iot esp32 live risk safety',
            layer: window.layer_Top_High_Risk_Manholes_8,
            defaultOn: true,
            swatchType: 'dot',
            swatchColor: '#DC2626',
            kind: 'manhole',
            markerRadius: 6.5,
            enableTooltips: true
          },
          {
            id: 'critical-manholes',
            label: 'Critical Manholes (All)',
            tag: 'Archive',
            keywords: 'manhole critical solapur archive',
            layer: window.layer_Critical_Manholes_Solapur_7,
            defaultOn: false,
            swatchType: 'dot',
            swatchColor: '#91522D',
            kind: 'manhole',
            markerRadius: 4.5,
            enableTooltips: false
          },
          {
            id: 'chamber-manholes',
            label: 'Chamber Manholes',
            tag: 'Chamber',
            keywords: 'manhole chamber inspection',
            layer: window.layer_Chamber_Manhole_4_6,
            defaultOn: false,
            swatchType: 'dot',
            swatchColor: '#C43C39',
            kind: 'manhole',
            markerRadius: 4.0,
            enableTooltips: false
          }
        ]
      },
      {
        id: 'drainage-utilities',
        title: 'Drainage & Utilities',
        defaultOpen: true,
        type: 'layers',
        icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14h16M4 10h16M10 4v16M14 4v16"></path></svg>',
        items: [
          {
            id: 'sewer-network',
            label: 'Sewer Pipeline Network',
            tag: 'Pipeline',
            keywords: 'sewer pipe pipeline network drainage utilities',
            layer: window.layer_Sewer_Pipeline_Network_3_5,
            defaultOn: true,
            swatchType: 'line',
            swatchColor: '#888888',
            kind: 'vector',
            popupMeta: { title: 'Sewer Pipeline Network', category: 'Utilities' }
          },
          {
            id: 'storm-drainage',
            label: 'Storm & Street Drainage',
            tag: 'Drainage',
            keywords: 'storm street drain drainage nallah',
            layer: window.layer_Str_Drainage_1_4,
            defaultOn: true,
            swatchType: 'line',
            swatchColor: '#2979B9',
            kind: 'vector',
            popupMeta: { title: 'Storm & Street Drainage', category: 'Drainage' }
          }
        ]
      },
      {
        id: 'boundaries-roads',
        title: 'Boundaries & Roads',
        defaultOpen: false,
        type: 'layers',
        icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon></svg>',
        items: [
          {
            id: 'ward-boundaries',
            label: 'Ward Boundaries (2026)',
            tag: 'Wards',
            keywords: 'ward prabhag boundary 2026',
            layer: window.layer_Ward_2026_5_9,
            defaultOn: true,
            swatchType: 'poly',
            swatchColor: '#232323',
            kind: 'vector',
            popupMeta: { title: 'Electoral Ward (2026)', category: 'Ward Boundary' }
          },
          {
            id: 'municipal-boundary',
            label: 'Municipal Boundary',
            tag: 'Boundary',
            keywords: 'municipal corporation smc boundary city',
            layer: window.layer_Muncipal_Boundary_7_2,
            defaultOn: true,
            swatchType: 'poly',
            swatchColor: '#000000',
            kind: 'vector',
            popupMeta: { title: 'Solapur Municipal Boundary', category: 'Jurisdiction' }
          },
          {
            id: 'road-network',
            label: 'Road Network',
            tag: 'Roads',
            keywords: 'road street transport highway',
            layer: window.layer_Road_2_3,
            defaultOn: false,
            swatchType: 'line',
            swatchColor: '#E15989',
            kind: 'vector',
            popupMeta: { title: 'Road Network', category: 'Transport' }
          }
        ]
      },
      {
        id: 'basemaps',
        title: 'Basemaps',
        defaultOpen: false,
        type: 'basemaps',
        icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>',
        items: [
          {
            id: 'google-satellite',
            label: 'Google Satellite',
            tag: 'Basemap',
            keywords: 'basemap google satellite imagery aerial',
            layer: window.layer_GoogleSatellite_1,
            defaultOn: true,
            swatchStyle: 'background:#1E3A5F;'
          },
          {
            id: 'google-terrain',
            label: 'Google Terrain',
            tag: 'Basemap',
            keywords: 'basemap google terrain relief topography',
            layer: window.layer_GoogleTerrain_0,
            defaultOn: false,
            swatchStyle: 'background:#A7C4A0;'
          },
          {
            id: 'none',
            label: 'None (Vector Only)',
            tag: 'Clean Canvas',
            keywords: 'basemap none vector clean canvas off',
            layer: null,
            defaultOn: false,
            swatchStyle: 'background:#F8FAFC;border-style:dashed;'
          }
        ]
      }
    ];
  }

  function buildSwatchHtml(type, color) {
    if (type === 'line') {
      return '<span class="smc-layer-swatch" aria-hidden="true"><span class="smc-swatch-line" style="background:' + escapeHtml(color) + '"></span></span>';
    }
    if (type === 'poly') {
      return '<span class="smc-layer-swatch" aria-hidden="true"><span class="smc-swatch-poly" style="border-color:' + escapeHtml(color) + '"></span></span>';
    }
    return '<span class="smc-layer-swatch" aria-hidden="true"><span class="smc-swatch-dot" style="background:' + escapeHtml(color) + '"></span></span>';
  }

  function setLayerVisible(layer, visible) {
    if (!window.map || !layer) return;
    var active = window.map.hasLayer(layer);
    if (visible && !active) {
      window.map.addLayer(layer);
    } else if (!visible && active) {
      window.map.removeLayer(layer);
    }
  }

  function applyBasemapSelection(selectedId, basemapItems) {
    basemapItems.forEach(function (bm) {
      if (bm.layer) {
        setLayerVisible(bm.layer, bm.id === selectedId);
      }
    });

    if (dom.catalogAccordions) {
      dom.catalogAccordions.querySelectorAll('.smc-basemap-option').forEach(function (card) {
        card.classList.toggle('is-active', card.getAttribute('data-basemap-id') === selectedId);
      });
    }
  }

  function filterLayerCatalog(query) {
    if (!dom.catalogAccordions) return;
    var q = String(query || '').trim().toLowerCase();
    var cards = dom.catalogAccordions.querySelectorAll('.smc-accordion-card');
    var totalMatched = 0;

    cards.forEach(function (card) {
      var groupId = card.getAttribute('data-group-id');
      var rows = card.querySelectorAll('[data-search-text]');
      var groupMatches = 0;

      rows.forEach(function (row) {
        var text = row.getAttribute('data-search-text') || '';
        var match = !q || text.indexOf(q) !== -1;
        row.hidden = !match;
        if (match) {
          groupMatches++;
          totalMatched++;
        }
      });

      if (q) {
        card.hidden = groupMatches === 0;
        card.classList.toggle('is-open', groupMatches > 0);
      } else {
        card.hidden = false;
        card.classList.toggle('is-open', Boolean(state.accordionStates[groupId]));
      }
    });

    if (dom.catalogEmpty) {
      dom.catalogEmpty.hidden = totalMatched > 0;
    }
  }

  function initLayerCatalog() {
    if (!window.map || !dom.catalogAccordions) return;

    var groups = getCatalogGroups();
    var allLayerItems = {};
    var basemapItems = [];
    var totalPhysicalLayers = 0;

    groups.forEach(function (group) {
      state.accordionStates[group.id] = group.defaultOpen;

      if (group.type === 'layers') {
        group.items.forEach(function (item) {
          totalPhysicalLayers++;
          allLayerItems[item.id] = item;
          setLayerVisible(item.layer, item.defaultOn);
          // Upgrade all default-ON vector layers immediately so popups are styled
          if (item.defaultOn && item.kind === 'vector' && item.layer) {
            ensureVectorLayerUpgraded(item.id, item.layer, item.popupMeta);
          }
        });
      } else if (group.type === 'basemaps') {
        group.items.forEach(function (item) {
          if (item.layer) totalPhysicalLayers++;
          basemapItems.push(item);
        });
      }
    });

    if (dom.layerCountBadge) {
      dom.layerCountBadge.textContent = totalPhysicalLayers + ' Layers';
    }

    // Render Accordion Cards
    var html = '';
    groups.forEach(function (group) {
      var bodyHtml = '';

      if (group.type === 'layers') {
        group.items.forEach(function (item) {
          var searchText = (item.label + ' ' + item.tag + ' ' + item.keywords + ' ' + group.title).toLowerCase();
          bodyHtml +=
            '<label class="smc-layer-row" data-search-text="' + escapeHtml(searchText) + '">' +
              '<span class="smc-layer-row-left">' +
                buildSwatchHtml(item.swatchType, item.swatchColor) +
                '<span class="smc-layer-label">' + escapeHtml(item.label) + '</span>' +
              '</span>' +
              '<span class="smc-layer-tag">' + escapeHtml(item.tag) + '</span>' +
              '<span class="smc-switch">' +
                '<input type="checkbox" class="smc-switch-input" data-layer-id="' + escapeHtml(item.id) + '"' + (item.defaultOn ? ' checked' : '') + '>' +
                '<span class="smc-switch-track" aria-hidden="true"></span>' +
              '</span>' +
            '</label>';
        });
      } else {
        bodyHtml += '<div class="smc-basemap-options" role="radiogroup" aria-label="Basemap Options">';
        group.items.forEach(function (item) {
          var searchText = (item.label + ' ' + item.tag + ' ' + item.keywords + ' ' + group.title).toLowerCase();
          bodyHtml +=
            '<label class="smc-basemap-option' + (item.defaultOn ? ' is-active' : '') + '" data-basemap-id="' + escapeHtml(item.id) + '" data-search-text="' + escapeHtml(searchText) + '">' +
              '<span class="smc-basemap-left">' +
                '<input type="radio" name="smc-basemap" class="smc-basemap-radio" value="' + escapeHtml(item.id) + '"' + (item.defaultOn ? ' checked' : '') + '>' +
                '<span class="smc-swatch-basemap" style="' + escapeHtml(item.swatchStyle) + '" aria-hidden="true"></span>' +
                '<span class="smc-basemap-name">' + escapeHtml(item.label) + '</span>' +
              '</span>' +
              '<span class="smc-layer-tag">' + escapeHtml(item.tag) + '</span>' +
            '</label>';
        });
        bodyHtml += '</div>';
      }

      html +=
        '<section class="smc-accordion-card' + (group.defaultOpen ? ' is-open' : '') + '" data-group-id="' + escapeHtml(group.id) + '">' +
          '<button type="button" class="smc-accordion-trigger" aria-expanded="' + (group.defaultOpen ? 'true' : 'false') + '">' +
            '<span class="smc-accordion-trigger-left">' +
              '<span class="smc-accordion-icon" aria-hidden="true">' + group.icon + '</span>' +
              '<span class="smc-accordion-title">' + escapeHtml(group.title) + '</span>' +
            '</span>' +
            '<svg class="smc-accordion-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
              '<polyline points="6 9 12 15 18 9"></polyline>' +
            '</svg>' +
          '</button>' +
          '<div class="smc-accordion-body">' +
            bodyHtml +
          '</div>' +
        '</section>';
    });

    dom.catalogAccordions.innerHTML = html;

    // Enforce default Basemap state
    applyBasemapSelection('google-satellite', basemapItems);

    // Accordion expand/collapse handlers
    dom.catalogAccordions.querySelectorAll('.smc-accordion-trigger').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var card = btn.closest('.smc-accordion-card');
        if (!card) return;
        var groupId = card.getAttribute('data-group-id');
        var isOpen = card.classList.toggle('is-open');
        btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        state.accordionStates[groupId] = isOpen;
      });
    });

    // Operational layer toggle switch handlers
    dom.catalogAccordions.querySelectorAll('input[type="checkbox"][data-layer-id]').forEach(function (input) {
      input.addEventListener('change', function () {
        var id = input.getAttribute('data-layer-id');
        var item = allLayerItems[id];
        if (!item || !item.layer) return;

        if (input.checked) {
          if (item.kind === 'manhole') {
            ensureManholeLayerUpgraded(item.id, item.layer, item.markerRadius, null, item.enableTooltips);
          } else if (item.kind === 'vector') {
            ensureVectorLayerUpgraded(item.id, item.layer, item.popupMeta);
          }
        }
        setLayerVisible(item.layer, input.checked);
      });
    });

    // Basemap radio handlers (including "None (Vector Only)")
    dom.catalogAccordions.querySelectorAll('input[name="smc-basemap"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (radio.checked) {
          applyBasemapSelection(radio.value, basemapItems);
        }
      });
    });

    // Live Layer Search input
    if (dom.layerSearch) {
      dom.layerSearch.addEventListener('input', function () {
        filterLayerCatalog(dom.layerSearch.value);
      });
    }
  }

  // =========================================================================
  // Central Manhole Selection (Manhole #01 — LIVE ESP32)
  // =========================================================================
  function bindPopupHistoryClick() {
    var btn = document.getElementById('smc-popup-history-btn');
    if (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        openHistoryDrawer();
      });
    }
  }

  function initCentralAndSimulatedNodes() {
    if (typeof window.map === 'undefined' || !window.map || typeof window.L === 'undefined') {
      return;
    }

    fixMapPaneOrder();

    if (!window.map.getPane('pane_IoT_Live_Nodes')) {
      window.map.createPane('pane_IoT_Live_Nodes');
      window.map.getPane('pane_IoT_Live_Nodes').style.zIndex = 650;
    }

    var topRiskGroup = window.layer_Top_High_Risk_Manholes_8;
    var targetLatLng = L.latLng(CENTRAL_SOLAPUR_TARGET[0], CENTRAL_SOLAPUR_TARGET[1]);
    var chosenLayer = null;
    var minDistance = Infinity;

    if (topRiskGroup) {
      walkSublayers(topRiskGroup, function (child) {
        if (typeof child.getLatLng !== 'function') return;
        var d = targetLatLng.distanceTo(child.getLatLng());
        if (d < minDistance) {
          minDistance = d;
          chosenLayer = child;
        }
      });
    }

    if (chosenLayer) {
      var ll = chosenLayer.getLatLng();
      state.liveNodeCoords = [ll.lat, ll.lng];
      state.liveNodeFeatureId = formatManholeId(
        chosenLayer.feature && chosenLayer.feature.properties,
        0
      );
      topRiskGroup.removeLayer(chosenLayer);
    }

    // Create Live ESP32 Halo Ring + Prominent Marker
    liveHaloRing = L.circleMarker(state.liveNodeCoords, {
      pane: 'pane_IoT_Live_Nodes',
      radius: 19,
      color: COLORS.neutral,
      weight: 2.5,
      opacity: 0.75,
      fillColor: COLORS.neutral,
      fillOpacity: 0.2,
      interactive: false,
      className: 'smc-live-halo-ring'
    }).addTo(window.map);

    manholeMarker = L.circleMarker(state.liveNodeCoords, {
      pane: 'pane_IoT_Live_Nodes',
      radius: 10.5,
      color: '#FFFFFF',
      weight: 3,
      opacity: 1,
      fillColor: COLORS.neutral,
      fillOpacity: 0.96,
      interactive: true,
      className: 'smc-live-node-marker'
    }).addTo(window.map);

    manholeMarker.bindTooltip(
      'Manhole #01 (' + state.liveNodeFeatureId + ') — LIVE ESP32',
      { direction: 'top', offset: [0, -12] }
    );

    manholeMarker.on('click', function (e) {
      if (e && e.originalEvent) {
        L.DomEvent.stopPropagation(e.originalEvent);
      }
      openLiveNodePopup();
    });

    // Upgrade Top_High_Risk_Manholes immediately; other manhole layers upgrade on toggle ON
    ensureManholeLayerUpgraded('top-high-risk', topRiskGroup, 6.5, chosenLayer, true);

    if (window.layer_Critical_Manholes_Solapur_7 && window.map.hasLayer(window.layer_Critical_Manholes_Solapur_7)) {
      ensureManholeLayerUpgraded('critical-manholes', window.layer_Critical_Manholes_Solapur_7, 4.5, null, false);
    }
    if (window.layer_Chamber_Manhole_4_6 && window.map.hasLayer(window.layer_Chamber_Manhole_4_6)) {
      ensureManholeLayerUpgraded('chamber-manholes', window.layer_Chamber_Manhole_4_6, 4.0, null, false);
    }

    setInterval(tickSimulatedNodes, SIM_TICK_INTERVAL_MS);
  }

  function getLivePopupHtml() {
    return buildIotPopupHtml({
      title: 'Manhole #01 (' + state.liveNodeFeatureId + ')',
      isLive: true,
      coords: state.liveNodeCoords,
      data: state.liveData,
      updatedAt: state.lastUpdatedAt
    });
  }

  function openLiveNodePopup() {
    if (!window.map || !manholeMarker) return;
    var popup = L.popup({
      maxWidth: getPopupMaxWidth(),
      autoPan: true,
      autoPanPadding: [16, 16]
    })
      .setLatLng(state.liveNodeCoords)
      .setContent(getLivePopupHtml())
      .openOn(window.map);

    state.livePopup = popup;
    bindPopupHistoryClick();
    popup.once('remove', function () {
      if (state.livePopup === popup) {
        state.livePopup = null;
      }
    });
  }

  function updateLiveMarkerVisuals() {
    if (!manholeMarker) return;

    var info = state.liveData ? resolveZoneInfo(state.liveData, false) : null;
    var fillColor = info ? info.color : COLORS.neutral;
    var isCritical = Boolean(info && info.isCritical);

    manholeMarker.setStyle({
      fillColor: fillColor,
      color: '#FFFFFF',
      weight: 3,
      fillOpacity: 0.96
    });

    var markerEl = typeof manholeMarker.getElement === 'function' ? manholeMarker.getElement() : null;
    if (markerEl) {
      markerEl.classList.toggle('is-pulsing', isCritical);
    }

    if (liveHaloRing) {
      liveHaloRing.setStyle({
        color: fillColor,
        fillColor: fillColor,
        opacity: 0.8,
        fillOpacity: 0.25
      });
      var haloEl = typeof liveHaloRing.getElement === 'function' ? liveHaloRing.getElement() : null;
      if (haloEl) {
        haloEl.classList.toggle('is-critical', isCritical);
      }
    }

    if (state.livePopup && state.livePopup.isOpen()) {
      state.livePopup.setContent(getLivePopupHtml());
      bindPopupHistoryClick();
    }
  }

  function locateLiveNode() {
    if (typeof window.map === 'undefined' || !window.map) return;
    if (state.mobileSidebarOpen) {
      setMobileSidebarOpen(false);
    }
    window.map.flyTo(state.liveNodeCoords, 18, {
      animate: true,
      duration: 0.9
    });
    setTimeout(openLiveNodePopup, 450);
  }

  // =========================================================================
  // Connection Status & Conditional Emergency Top Banner
  // =========================================================================
  function setConnectionStatus(isOnline) {
    state.isOnline = isOnline;
    dom.connectionPill.classList.remove('is-live', 'is-offline');
    if (isOnline) {
      dom.connectionPill.classList.add('is-live');
      dom.connectionText.innerHTML =
        '<span class="smc-label-desktop">LIVE &bull; 2s</span><span class="smc-label-mobile">LIVE</span>';
    } else {
      dom.connectionPill.classList.add('is-offline');
      dom.connectionText.textContent = 'OFFLINE';
    }
  }

  function updateLiveAlertState() {
    var data = state.liveData;
    if (!data) return;

    var info = resolveZoneInfo(data, false);
    var distance = toFiniteNumber(data.distance, null);
    var gas = toFiniteNumber(data.gas, null);

    if (info.zone >= 2) {
      var distLabel = distance !== null ? distance.toFixed(1) + ' cm' : '--';
      var gasLabel = gas !== null ? Math.round(gas) + ' PPM' : '--';
      var hazardPrefix = (info.status === 'GAS_DANGER' || (gas !== null && gas > 1000))
        ? 'TOXIC GAS HAZARD'
        : (info.zone >= 3 ? 'CRITICAL OVERFLOW ALERT' : 'DANGER ALERT');

      dom.emergencyText.textContent =
        hazardPrefix + ' — Manhole #01 (' + state.liveNodeFeatureId + ' • ' + info.status + ') • Water Distance: ' +
        distLabel + ' | Gas: ' + gasLabel;
      dom.emergencyBanner.hidden = false;
      dom.workspace.classList.add('has-emergency');
    } else {
      dom.emergencyBanner.hidden = true;
      dom.workspace.classList.remove('has-emergency');
    }

    updateLiveMarkerVisuals();
  }

  // =========================================================================
  // Live Firebase Polling (Every 2000ms)
  // =========================================================================
  function fetchLiveTelemetry() {
    fetch(LIVE_NODE_ENDPOINT, { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(function (data) {
        if (!data || typeof data !== 'object') {
          throw new Error('Invalid telemetry payload');
        }
        state.liveData = data;
        state.lastUpdatedAt = new Date();
        setConnectionStatus(true);
        updateLiveAlertState();
      })
      .catch(function () {
        setConnectionStatus(false);
      });
  }

  // =========================================================================
  // Alert History Drawer (On-Demand Fetch + IST Formatting + CSV Export)
  // =========================================================================
  function normalizeAlertsPayload(payload) {
    if (!payload || typeof payload !== 'object') return [];

    var entries = Array.isArray(payload)
      ? payload.map(function (item, idx) { return { id: String(idx), record: item }; })
      : Object.keys(payload).map(function (key) { return { id: key, record: payload[key] }; });

    var normalized = [];
    for (var i = 0; i < entries.length; i++) {
      var rec = entries[i].record;
      if (!rec || typeof rec !== 'object') continue;

      var zone = toFiniteNumber(rec.zone, 0);
      var status = rec.status ? String(rec.status).trim().toUpperCase() : 'UNKNOWN';
      var isAlertTier = zone >= 1 || /WARN|DANGER|CRIT|GAS/i.test(status);
      if (!isAlertTier) continue;

      var epochMs = parseTimestampToEpochMs(rec.timestamp);
      var dateObj = epochMs !== null ? new Date(epochMs) : null;

      normalized.push({
        id: entries[i].id,
        epochMs: epochMs !== null ? epochMs : 0,
        dateStr: dateObj ? formatIstDate(dateObj) : 'Unknown Date',
        timeStr: dateObj ? formatIstTime(dateObj) : 'Unknown Time',
        status: status,
        zone: zone,
        distance: toFiniteNumber(rec.distance, null),
        gas: toFiniteNumber(rec.gas, null)
      });
    }

    normalized.sort(function (a, b) {
      return b.epochMs - a.epochMs;
    });

    return normalized;
  }

  function updateAlertCountBadge() {
    var count = state.alerts.length;
    if (count > 0) {
      dom.alertCountBadge.textContent = count > 99 ? '99+' : String(count);
      dom.alertCountBadge.hidden = false;
    } else {
      dom.alertCountBadge.textContent = '0';
      dom.alertCountBadge.hidden = true;
    }
  }

  function renderAlertsList() {
    if (state.isLoadingAlerts) {
      dom.alertsList.innerHTML = '<div class="smc-alert-state-box">Loading alert history from Firebase...</div>';
      return;
    }

    if (!state.alertsLoadedOnce) {
      dom.alertsList.innerHTML = '<div class="smc-alert-state-box">Open this panel or click Refresh to fetch recorded threshold alerts.</div>';
      return;
    }

    if (state.alerts.length === 0) {
      dom.alertsSummary.textContent = '0 alerts recorded';
      dom.btnExportCsv.disabled = true;
      dom.alertsList.innerHTML =
        '<div class="smc-alert-state-box">No Yellow (Warning) or Red (Danger/Critical) alerts recorded for Manhole #01.</div>';
      return;
    }

    dom.alertsSummary.textContent = state.alerts.length + (state.alerts.length === 1 ? ' alert recorded' : ' alerts recorded');
    dom.btnExportCsv.disabled = false;

    var html = '';
    for (var i = 0; i < state.alerts.length; i++) {
      var item = state.alerts[i];
      var isDanger = item.zone >= 2 || /DANGER|CRIT|GAS/i.test(item.status);
      var cardClass = isDanger ? 'smc-alert-card is-danger' : 'smc-alert-card';
      var badgeClass = isDanger ? 'zone-danger' : 'zone-warning';
      var distText = item.distance !== null ? item.distance.toFixed(1) + ' cm' : '--';
      var gasText = item.gas !== null ? String(Math.round(item.gas)) : '--';

      html +=
        '<article class="' + cardClass + '">' +
          '<div class="smc-alert-card-top">' +
            '<span class="smc-safety-badge ' + badgeClass + '">' + escapeHtml(item.status) + '</span>' +
            '<span class="smc-alert-datetime">' + escapeHtml(item.dateStr + ' • ' + item.timeStr) + '</span>' +
          '</div>' +
          '<div class="smc-alert-card-metrics">' +
            '<div class="smc-alert-kv">' +
              '<span class="smc-alert-k">Zone</span>' +
              '<span class="smc-alert-v">Zone ' + escapeHtml(item.zone) + '</span>' +
            '</div>' +
            '<div class="smc-alert-kv">' +
              '<span class="smc-alert-k">Distance</span>' +
              '<span class="smc-alert-v">' + escapeHtml(distText) + '</span>' +
            '</div>' +
            '<div class="smc-alert-kv">' +
              '<span class="smc-alert-k">Gas</span>' +
              '<span class="smc-alert-v">' + escapeHtml(gasText) + '</span>' +
            '</div>' +
          '</div>' +
        '</article>';
    }

    dom.alertsList.innerHTML = html;
  }

  function fetchAlertHistory() {
    if (state.isLoadingAlerts) return;
    state.isLoadingAlerts = true;
    dom.btnRefreshAlerts.disabled = true;
    dom.alertsSummary.textContent = 'Syncing...';
    renderAlertsList();

    fetch(ALERT_HISTORY_ENDPOINT, { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(function (payload) {
        state.alerts = normalizeAlertsPayload(payload);
        state.alertsLoadedOnce = true;
        state.isLoadingAlerts = false;
        dom.btnRefreshAlerts.disabled = false;
        updateAlertCountBadge();
        renderAlertsList();
      })
      .catch(function () {
        state.isLoadingAlerts = false;
        dom.btnRefreshAlerts.disabled = false;
        dom.alertsSummary.textContent = 'Fetch failed';
        dom.alertsList.innerHTML =
          '<div class="smc-alert-state-box">Unable to load alert history. Check network connection and click Refresh.</div>';
      });
  }

  function openHistoryDrawer() {
    if (state.mobileSidebarOpen) {
      setMobileSidebarOpen(false);
    }
    state.drawerOpen = true;
    dom.historyDrawer.classList.add('is-open');
    dom.historyDrawer.setAttribute('aria-hidden', 'false');
    fetchAlertHistory();
  }

  function closeHistoryDrawer() {
    state.drawerOpen = false;
    dom.historyDrawer.classList.remove('is-open');
    dom.historyDrawer.setAttribute('aria-hidden', 'true');
  }

  function csvEscape(value) {
    var str = String(value == null ? '' : value);
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function exportAlertsCsv() {
    if (!state.alerts || state.alerts.length === 0) return;

    var rows = [['Date', 'Time', 'Status', 'Zone', 'Distance_cm', 'Gas_Value']];
    for (var i = 0; i < state.alerts.length; i++) {
      var item = state.alerts[i];
      rows.push([
        item.dateStr,
        item.timeStr,
        item.status,
        item.zone,
        item.distance !== null ? item.distance.toFixed(1) : '',
        item.gas !== null ? Math.round(item.gas) : ''
      ]);
    }

    var csvContent = rows.map(function (row) {
      return row.map(csvEscape).join(',');
    }).join('\r\n');

    var blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var todayStamp = new Date().toISOString().slice(0, 10);

    var link = document.createElement('a');
    link.href = url;
    link.download = 'Solapur_SMC_Manhole_01_Alerts_' + todayStamp + '.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  // =========================================================================
  // Mobile Drawer & Desktop Sidebar Toggle Wiring
  // =========================================================================
  function setMobileSidebarOpen(open) {
    state.mobileSidebarOpen = Boolean(open);
    dom.controlColumn.classList.toggle('is-mobile-open', state.mobileSidebarOpen);
    if (dom.mobileBackdrop) {
      dom.mobileBackdrop.hidden = !state.mobileSidebarOpen;
    }
    if (dom.mobileLayersBtn) {
      dom.mobileLayersBtn.setAttribute('aria-expanded', state.mobileSidebarOpen ? 'true' : 'false');
    }
  }

  function bindEvents() {
    dom.btnLocate.addEventListener('click', locateLiveNode);
    dom.btnEmergencyLocate.addEventListener('click', locateLiveNode);

    dom.btnHistory.addEventListener('click', function () {
      if (state.drawerOpen) {
        closeHistoryDrawer();
      } else {
        openHistoryDrawer();
      }
    });

    dom.btnCloseDrawer.addEventListener('click', closeHistoryDrawer);
    dom.btnRefreshAlerts.addEventListener('click', fetchAlertHistory);
    dom.btnExportCsv.addEventListener('click', exportAlertsCsv);

    if (dom.columnToggle) {
      dom.columnToggle.addEventListener('click', function () {
        var collapsed = dom.controlColumn.classList.toggle('is-collapsed');
        dom.mapStage.classList.toggle('is-panel-collapsed', collapsed);
        dom.columnToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        dom.columnToggle.title = collapsed ? 'Expand Control Panel' : 'Collapse Control Panel';
        dom.columnToggle.setAttribute('aria-label', dom.columnToggle.title);
      });
    }

    if (dom.mobileLayersBtn) {
      dom.mobileLayersBtn.addEventListener('click', function () {
        setMobileSidebarOpen(!state.mobileSidebarOpen);
      });
    }

    if (dom.mobileCloseSidebarBtn) {
      dom.mobileCloseSidebarBtn.addEventListener('click', function () {
        setMobileSidebarOpen(false);
      });
    }

    if (dom.mobileBackdrop) {
      dom.mobileBackdrop.addEventListener('click', function () {
        setMobileSidebarOpen(false);
      });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (state.drawerOpen) closeHistoryDrawer();
        if (state.mobileSidebarOpen) setMobileSidebarOpen(false);
      }
    });
  }

  function init() {
    setupResponsiveMapHandling();
    initLayerCatalog();
    initCentralAndSimulatedNodes();
    bindEvents();

    // Initial live fetch + 2000ms polling loop
    fetchLiveTelemetry();
    setInterval(fetchLiveTelemetry, LIVE_POLL_INTERVAL_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
