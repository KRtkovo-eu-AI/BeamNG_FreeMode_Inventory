angular.module('beamng.apps')
.directive('vehiclePartsPainting', ['$injector', function ($injector) {
  function resolveBngApi() {
    if (typeof window !== 'undefined' && window.bngApi) {
      return window.bngApi;
    }

    if ($injector) {
      try {
        const service = $injector.get('bngApi');
        if (service) { return service; }
      } catch (err) {
        if (typeof window !== 'undefined' && window.console && typeof window.console.warn === 'function') {
          window.console.warn('VehiclePartsPainting: Angular bngApi service unavailable and no global bngApi found.', err);
        }
      }
    }

    if (typeof window !== 'undefined' && window.console && typeof window.console.error === 'function') {
      window.console.error('VehiclePartsPainting: Unable to access bngApi, vehicle highlighting and paint commands will be disabled.');
    }

    const noop = function () { };
    return {
      engineLua: noop
    };
  }

  const bngApi = resolveBngApi();
  const testHooks = (typeof window !== 'undefined' && window.__vehiclePartsPaintingTestHooks)
    ? window.__vehiclePartsPaintingTestHooks
    : null;

  return {
    templateUrl: '/ui/modules/apps/vehiclePartsPainting/app.html',
    replace: true,
    restrict: 'EA',
    scope: true,
    controller: ['$scope', '$element', '$timeout', function ($scope, $element, $timeout) {
      const state = {
        vehicleId: null,
        parts: [],
        partsTree: [],
        filteredTree: [],
        basePaints: [],
        originalBasePaints: [],
        selectedPartPath: null,
        selectedPart: null,
        hoveredPartPath: null,
        hasUserSelectedPart: false,
        filterText: '',
        filteredParts: [],
        filteringActive: false,
        filterResults: [],
        expandedNodes: {},
        minimized: false,
        minimizedAlignment: 'left',
        minimizedInlineStyle: {},
        basePaintCollapsed: false,
        randomizerCollapsed: true,
        randomizerProgress: {
          active: false,
          visible: false,
          cancelRequested: false,
          total: 0,
          processedCount: 0,
          currentIndex: 0,
          currentPartLabel: '',
          currentPartPath: null
        },
        partPaintCollapsed: false,
        configToolsCollapsed: true,
        savedConfigs: [],
        selectedSavedConfig: null,
        configNameInput: '',
        isSavingConfig: false,
        isSpawningConfig: false,
        saveErrorMessage: null,
        showReplaceConfirmation: false,
        pendingConfigName: null,
        pendingSanitizedName: null,
        pendingExistingConfig: null,
        colorPresets: [],
        paletteCollapse: {
          base: Object.create(null),
          part: Object.create(null)
        },
        removePresetDialog: {
          visible: false,
          preset: null
        },
        deleteConfigDialog: {
          visible: false,
          config: null,
          isDeleting: false
        },
        liveryEditorConfirmation: {
          visible: false
        },
        liveryEditorSupported: null,
        motionWarning: {
          moving: false,
          acknowledged: false,
          dialogVisible: false,
          speed: 0,
          vehicleId: null,
          pending: false
        }
      };

      $scope.state = state;
      $scope.editedPaints = [];
      $scope.basePaintEditors = [];

      const colorPickerState = {
        context: null,
        index: null,
        targetPaint: null,
        working: null,
        hsv: { h: 0, s: 0, v: 1 },
        rectBounds: null,
        visible: false
      };
      let suppressHsvSync = false;
      let hsvRectDragging = false;
      const RANDOMIZER_STEP_DELAY_MS = 40;
      let randomizerRun = null;

      $scope.colorPickerState = colorPickerState;

      const globalWindow = (typeof window !== 'undefined') ? window : null;
      const MINIMIZED_ICON_SIZE = 48;
      const MINIMIZED_STATE_STORAGE_KEY = 'vehiclePartsPainting.minimizedState';

      function getStorage(storageType) {
        if (!globalWindow) { return null; }
        try {
          const storage = globalWindow[storageType];
          if (!storage) { return null; }
          return storage;
        } catch (err) {
          return null;
        }
      }

      function getPersistentStorage() {
        const local = getStorage('localStorage');
        if (local) { return local; }
        return getStorage('sessionStorage');
      }

      function clearPersistedMinimizedState() {
        const storages = [getStorage('localStorage'), getStorage('sessionStorage')];
        for (let i = 0; i < storages.length; i++) {
          const storage = storages[i];
          if (!storage) { continue; }
          try {
            storage.removeItem(MINIMIZED_STATE_STORAGE_KEY);
          } catch (err) {
            /* no-op */
          }
        }
      }

      function readPersistedMinimizedState(storage) {
        if (!storage) { return null; }

        try {
          const raw = storage.getItem(MINIMIZED_STATE_STORAGE_KEY);
          if (!raw || typeof raw !== 'string') { return null; }
          return raw;
        } catch (err) {
          return null;
        }
      }

      function buildMinimizedInlineStyle(alignment, offset) {
        if (alignment !== 'right') { return {}; }
        const numericOffset = typeof offset === 'number' && isFinite(offset) ? offset : 0;
        if (numericOffset <= 0) { return {}; }
        return {
          transform: 'translateX(' + numericOffset + 'px)'
        };
      }

      function persistMinimizedState(minimized, alignment, offset) {
        if (!minimized) {
          clearPersistedMinimizedState();
          return;
        }

        const storage = getPersistentStorage();
        if (!storage) { return; }

        clearPersistedMinimizedState();

        const payload = {
          minimized: true,
          alignment: alignment === 'right' ? 'right' : 'left'
        };

        if (typeof offset === 'number' && isFinite(offset) && offset > 0) {
          payload.offset = offset;
        }

        try {
          storage.setItem(MINIMIZED_STATE_STORAGE_KEY, JSON.stringify(payload));
        } catch (err) {
          /* no-op */
        }
      }

      function loadPersistedMinimizedState() {
        const primaryStorage = getPersistentStorage();
        let raw = readPersistedMinimizedState(primaryStorage);

        if (!raw) {
          const sessionStorage = getStorage('sessionStorage');
          if (sessionStorage && sessionStorage !== primaryStorage) {
            raw = readPersistedMinimizedState(sessionStorage);
            if (raw) {
              if (primaryStorage) {
                try {
                  primaryStorage.setItem(MINIMIZED_STATE_STORAGE_KEY, raw);
                } catch (err) {
                  /* no-op */
                }
              }

              try {
                sessionStorage.removeItem(MINIMIZED_STATE_STORAGE_KEY);
              } catch (err) {
                /* no-op */
              }
            }
          }
        }

        if (!raw) { return null; }

        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object') { return null; }
          const minimized = !!parsed.minimized;
          const alignment = parsed.alignment === 'right' ? 'right' : 'left';
          const offset = typeof parsed.offset === 'number' && isFinite(parsed.offset) ? parsed.offset : 0;
          return {
            minimized: minimized,
            alignment: alignment,
            offset: offset
          };
        } catch (err) {
          return null;
        }
      }

      function getViewportWidth() {
        if (!globalWindow) { return 0; }
        const doc = globalWindow.document || null;
        const docEl = doc && doc.documentElement ? doc.documentElement : null;
        const body = doc ? doc.body : null;
        const innerWidth = globalWindow.innerWidth || 0;
        const docWidth = docEl && docEl.clientWidth ? docEl.clientWidth : 0;
        const bodyWidth = body && body.clientWidth ? body.clientWidth : 0;
        return Math.max(innerWidth, docWidth, bodyWidth);
      }

      function computeMinimizedPresentation() {
        const result = {
          alignment: 'left',
          style: {},
          offset: 0
        };

        const element = ($element && $element[0]) ? $element[0] : null;
        if (!element || typeof element.getBoundingClientRect !== 'function') { return result; }

        const viewportWidth = getViewportWidth();
        if (!viewportWidth) { return result; }

        const rect = element.getBoundingClientRect();
        if (!rect || !isFinite(rect.width) || rect.width <= 0) { return result; }

        const elementCenter = rect.left + (rect.width / 2);
        const viewportMid = viewportWidth / 2;
        if (elementCenter > viewportMid) {
          result.alignment = 'right';
          const offset = Math.max(0, rect.width - MINIMIZED_ICON_SIZE);
          result.offset = offset;
          if (offset > 0) {
            result.style = {
              transform: 'translateX(' + offset + 'px)'
            };
          }
        }

        return result;
      }

      const persistedMinimizedState = loadPersistedMinimizedState();
      if (persistedMinimizedState && persistedMinimizedState.minimized) {
        state.minimizedAlignment = persistedMinimizedState.alignment || 'left';
        state.minimizedInlineStyle = buildMinimizedInlineStyle(
          state.minimizedAlignment,
          persistedMinimizedState.offset
        );
        state.minimized = true;
      }

      const LIVERY_EDITOR_CONFIRMATION_TEXT = 'This is an early highly experimental preview of the Decal Editor. Please be aware that anything created with this feature may be lost in future hotfixes and updates. Do you wish to proceed?';
      const LIVERY_EDITOR_NO_VEHICLE_MESSAGE = 'Vehicle Livery Editor requires an active player vehicle.';
      const LIVERY_EDITOR_UNAVAILABLE_MESSAGE = 'Vehicle Livery Editor is not available in this UI.';
      const LIVERY_EDITOR_UNSUPPORTED_MESSAGE = 'Vehicle Livery Editor is not available for this vehicle.';
      const LIVERY_EDITOR_MESSAGE_CATEGORY = 'vehiclePartsPainting';
      const MOTION_WARNING_MESSAGE = 'Saving configurations while driving is disabled. Please stop the vehicle before saving.';

      const DEFAULT_CONFIG_PREVIEW_IMAGE = 'ui/modules/apps/vehiclePartsPainting/missing-preview.png';

      $scope.liveryEditorConfirmationText = LIVERY_EDITOR_CONFIRMATION_TEXT;
      $scope.motionWarningMessage = MOTION_WARNING_MESSAGE;

      const SAVED_CONFIG_FAST_REFRESH_INTERVAL_MS = 3000;
      const SAVED_CONFIG_FAST_REFRESH_ATTEMPTS = 12;
      let savedConfigRefreshTimeout = null;
      let savedConfigPreviewTracking = Object.create(null);
      let savedConfigPendingPreviewByName = Object.create(null);
      let savedConfigPreviewForceCounter = 0;
      let savedConfigsLoadedForVehicleId = null;
      let partLookup = Object.create(null);
      let partIndexLookup = Object.create(null);
      let treeNodesByPath = Object.create(null);
      let partsTreeDirty = false;
      let customPaintStateByPath = Object.create(null);
      let pendingLiveryEditorLaunch = null;
      let liverySupportRequestToken = 0;
      let liverySupportActiveRequestId = null;

      function clamp01(value) {
        value = parseFloat(value);
        if (isNaN(value)) { return 0; }
        return Math.min(1, Math.max(0, value));
      }

      function componentToHex(component) {
        const value = Math.round(clamp01(component) * 255);
        const hex = value.toString(16);
        return hex.length === 1 ? '0' + hex : hex;
      }

      function rgbToHex(r, g, b) {
        return ('#' + componentToHex(r) + componentToHex(g) + componentToHex(b)).toUpperCase();
      }

      function rgbToHsvColor(r, g, b) {
        r = clamp01(r / 255);
        g = clamp01(g / 255);
        b = clamp01(b / 255);
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const delta = max - min;
        let h = 0;
        if (delta > 0) {
          if (max === r) {
            h = ((g - b) / delta) % 6;
          } else if (max === g) {
            h = ((b - r) / delta) + 2;
          } else {
            h = ((r - g) / delta) + 4;
          }
          h *= 60;
        }
        if (h < 0) { h += 360; }
        const s = max === 0 ? 0 : delta / max;
        const v = max;
        return { h: h, s: s, v: v };
      }

      function hsvToRgbColor(h, s, v) {
        if (!isFinite(h)) { h = 0; }
        h = ((h % 360) + 360) % 360;
        s = clamp01(s);
        v = clamp01(v);
        const c = v * s;
        const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
        const m = v - c;
        let r1 = 0;
        let g1 = 0;
        let b1 = 0;
        const region = Math.floor(h / 60) % 6;
        switch (region) {
          case 0: r1 = c; g1 = x; b1 = 0; break;
          case 1: r1 = x; g1 = c; b1 = 0; break;
          case 2: r1 = 0; g1 = c; b1 = x; break;
          case 3: r1 = 0; g1 = x; b1 = c; break;
          case 4: r1 = x; g1 = 0; b1 = c; break;
          default: r1 = c; g1 = 0; b1 = x; break;
        }
        return {
          r: Math.round((r1 + m) * 255),
          g: Math.round((g1 + m) * 255),
          b: Math.round((b1 + m) * 255)
        };
      }

      function parseHtmlColor(value) {
        if (typeof value !== 'string') { return null; }
        let hex = value.trim();
        if (!hex) { return null; }
        if (hex.charAt(0) === '#') {
          hex = hex.substring(1);
        }
        if (hex.length === 3) {
          hex = hex.charAt(0) + hex.charAt(0) +
            hex.charAt(1) + hex.charAt(1) +
            hex.charAt(2) + hex.charAt(2);
        } else if (hex.length !== 6) {
          return null;
        }
        if (!/^[0-9a-fA-F]{6}$/.test(hex)) { return null; }
        return {
          r: parseInt(hex.substring(0, 2), 16),
          g: parseInt(hex.substring(2, 4), 16),
          b: parseInt(hex.substring(4, 6), 16)
        };
      }

      function syncHtmlColor(paint) {
        if (!paint) { return; }
        const color = sanitizeColor(paint);
        paint.htmlColor = rgbToHex(color.r / 255, color.g / 255, color.b / 255);
      }

      function clampColorByte(value) {
        value = parseFloat(value);
        if (!isFinite(value)) { return 0; }
        return Math.min(255, Math.max(0, Math.round(value)));
      }

      function ensureColorObject(paint) {
        if (!paint || typeof paint !== 'object') { return { r: 255, g: 255, b: 255 }; }
        if (!paint.color || typeof paint.color !== 'object') {
          paint.color = { r: 255, g: 255, b: 255 };
        }
        return paint.color;
      }

      function sanitizeColor(paint) {
        const color = ensureColorObject(paint);
        color.r = clampColorByte(color.r);
        color.g = clampColorByte(color.g);
        color.b = clampColorByte(color.b);
        return color;
      }

      function sanitizeFinishProperty(paint, key) {
        if (!paint || !key) { return; }
        const normalized = Math.round(clamp01(paint[key]) * 100) / 100;
        if (paint[key] !== normalized) {
          paint[key] = normalized;
        }
      }

      function createPickerWorkingPaint(paint) {
        if (!paint) { return null; }
        const working = angular.copy(paint);
        sanitizeColor(working);
        working.alpha = clamp01(working.alpha);
        working.metallic = clamp01(working.metallic);
        working.roughness = clamp01(working.roughness);
        working.clearcoat = clamp01(working.clearcoat);
        working.clearcoatRoughness = clamp01(working.clearcoatRoughness);
        syncHtmlColor(working);
        return working;
      }

      function getPaintHex(paint) {
        const color = sanitizeColor(paint);
        return rgbToHex(color.r / 255, color.g / 255, color.b / 255);
      }

      function getPaintCssColor(paint) {
        const color = sanitizeColor(paint);
        const alpha = clamp01(paint && typeof paint.alpha === 'number' ? paint.alpha : 1);
        return 'rgba(' + color.r + ',' + color.g + ',' + color.b + ',' + alpha + ')';
      }

      function sanitizePresetEntry(preset) {
        if (!preset || typeof preset !== 'object') { return null; }
        const rawName = typeof preset.name === 'string' ? preset.name.trim() : '';
        const valueArray = Array.isArray(preset.value) ? preset.value : [];
        const valueObject = preset.value && typeof preset.value === 'object' ? preset.value : {};
        const paintSource = preset.paint && typeof preset.paint === 'object' ? preset.paint : {};
        const paintBase = Array.isArray(paintSource.baseColor) ? paintSource.baseColor : (Array.isArray(preset.baseColor) ? preset.baseColor : null);

        let storageIndex = null;
        if (typeof preset.storageIndex === 'number' && isFinite(preset.storageIndex)) {
          storageIndex = Math.max(1, Math.round(preset.storageIndex));
        } else if (typeof preset.storageIndex === 'string' && preset.storageIndex.trim() !== '') {
          const parsedIndex = parseInt(preset.storageIndex, 10);
          if (!isNaN(parsedIndex)) {
            storageIndex = Math.max(1, parsedIndex);
          }
        }

        const rawR = paintBase && paintBase[0] !== undefined ? paintBase[0] : (valueArray[0] !== undefined ? valueArray[0] : valueObject.r);
        const rawG = paintBase && paintBase[1] !== undefined ? paintBase[1] : (valueArray[1] !== undefined ? valueArray[1] : valueObject.g);
        const rawB = paintBase && paintBase[2] !== undefined ? paintBase[2] : (valueArray[2] !== undefined ? valueArray[2] : valueObject.b);
        let rawA;
        if (paintBase && paintBase[3] !== undefined) {
          rawA = paintBase[3];
        } else if (valueArray[3] !== undefined) {
          rawA = valueArray[3];
        } else if (valueObject.a !== undefined) {
          rawA = valueObject.a;
        } else if (valueObject.alpha !== undefined) {
          rawA = valueObject.alpha;
        }

        const r = clamp01(rawR);
        const g = clamp01(rawG);
        const b = clamp01(rawB);
        const a = clamp01(rawA !== undefined ? rawA : 1);
        const hex = rgbToHex(r, g, b);

        function resolveNumeric(primary, fallback) {
          if (typeof primary === 'number' && isFinite(primary)) { return clamp01(primary); }
          if (typeof fallback === 'number' && isFinite(fallback)) { return clamp01(fallback); }
          return 0;
        }

        const paint = {
          baseColor: [r, g, b, a],
          metallic: resolveNumeric(paintSource.metallic, preset.metallic),
          roughness: resolveNumeric(paintSource.roughness, preset.roughness),
          clearcoat: resolveNumeric(paintSource.clearcoat, preset.clearcoat),
          clearcoatRoughness: resolveNumeric(paintSource.clearcoatRoughness, preset.clearcoatRoughness)
        };

        return {
          name: rawName || hex,
          value: paint.baseColor.slice(),
          paint: paint,
          storageIndex: storageIndex,
          hex: hex,
          cssColor: 'rgba(' + Math.round(r * 255) + ',' + Math.round(g * 255) + ',' + Math.round(b * 255) + ',' + a + ')',
          title: rawName ? (rawName + ' (' + hex + ')') : hex
        };
      }

      function decodeSettingsPresetArray(rawValue) {
        if (Array.isArray(rawValue)) { return rawValue; }
        if (typeof rawValue === 'string') {
          const trimmed = rawValue.trim();
          if (!trimmed) { return []; }
          try {
            const parsed = JSON.parse(trimmed);
            return Array.isArray(parsed) ? parsed : [];
          } catch (err) {
            if (globalWindow && globalWindow.console && typeof globalWindow.console.warn === 'function') {
              globalWindow.console.warn('VehiclePartsPainting: Failed to parse userPaintPresets JSON', err);
            }
          }
        }
        return [];
      }

      function convertPresetTableToArray(value) {
        if (!value || typeof value !== 'object') { return null; }
        if (Array.isArray(value)) { return value; }
        const keys = Object.keys(value);
        if (!keys.length) { return []; }
        const array = [];
        let hasNumericKey = false;
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i];
          if (!Object.prototype.hasOwnProperty.call(value, key)) { continue; }
          if (key === 'length' || key === 'n') { continue; }
          if (!/^[0-9]+$/.test(key)) { continue; }
          const index = parseInt(key, 10);
          if (!isFinite(index) || index < 1) { continue; }
          array[index - 1] = value[key];
          hasNumericKey = true;
        }
        if (!hasNumericKey) {
          const length = typeof value.length === 'number' ? value.length : null;
          const nValue = typeof value.n === 'number' ? value.n : null;
          const maxIndex = Math.max(length || 0, nValue || 0);
          if (maxIndex > 0) {
            for (let i = 1; i <= maxIndex; i++) {
              const candidate = value[i] !== undefined ? value[i] : value[String(i)];
              if (candidate !== undefined) {
                array[i - 1] = candidate;
                hasNumericKey = true;
              }
            }
          }
          if (!hasNumericKey) {
            if ((length !== null && length <= 0) || (nValue !== null && nValue <= 0)) { return []; }
            return null;
          }
        }
        let lastDefinedIndex = array.length - 1;
        while (lastDefinedIndex >= 0 && array[lastDefinedIndex] === undefined) {
          lastDefinedIndex--;
        }
        array.length = lastDefinedIndex + 1;
        return array;
      }

      function cloneSanitizedPresets(presets) {
        const sanitizedList = [];
        if (!Array.isArray(presets)) { return sanitizedList; }
        for (let i = 0; i < presets.length; i++) {
          const sanitized = sanitizePresetEntry(presets[i]);
          if (sanitized) {
            sanitizedList.push(sanitized);
          }
        }
        return sanitizedList;
      }

      function serializeColorPresetsForStorage(presets) {
        const storage = [];
        if (!Array.isArray(presets)) { return storage; }
        for (let i = 0; i < presets.length; i++) {
          const sanitized = sanitizePresetEntry(presets[i]);
          if (!sanitized || !sanitized.paint || !Array.isArray(sanitized.paint.baseColor)) { continue; }
          const base = sanitized.paint.baseColor;
          const entry = {
            baseColor: [
              clamp01(base[0]),
              clamp01(base[1]),
              clamp01(base[2]),
              clamp01(base[3] != null ? base[3] : 1)
            ],
            metallic: clamp01(sanitized.paint.metallic),
            roughness: clamp01(sanitized.paint.roughness),
            clearcoat: clamp01(sanitized.paint.clearcoat),
            clearcoatRoughness: clamp01(sanitized.paint.clearcoatRoughness)
          };
          if (sanitized.name) {
            entry.name = sanitized.name;
          }
          storage.push(entry);
        }
        return storage;
      }

      function closeRemovePresetDialog() {
        cancelPresetHoldTimer();
        presetHoldTriggered = false;
        state.removePresetDialog.visible = false;
        state.removePresetDialog.preset = null;
      }

      const PRESET_HOLD_DURATION_MS = 650;
      let presetHoldTimeout = null;
      let presetHoldTriggered = false;

      function cancelPresetHoldTimer() {
        if (presetHoldTimeout) {
          $timeout.cancel(presetHoldTimeout);
          presetHoldTimeout = null;
        }
      }

      function openRemovePresetDialog(preset) {
        if (!preset || preset.storageIndex === null || preset.storageIndex === undefined) {
          return;
        }
        cancelPresetHoldTimer();
        state.removePresetDialog.visible = true;
        state.removePresetDialog.preset = angular.copy(preset);
      }

      function getPaletteCollapseContainer(context) {
        if (!state.paletteCollapse || typeof state.paletteCollapse !== 'object') { return null; }
        if (context === 'base') { return state.paletteCollapse.base; }
        if (context === 'part') { return state.paletteCollapse.part; }
        return null;
      }

      function updateColorPresets(rawPresets, options) {
        options = options || {};
        const preserveExistingOnEmpty = options && options.preserveExistingOnEmpty === true;
        if (rawPresets === undefined) { return; }
        if (rawPresets === null) {
          // Some state refresh payloads omit preset data by sending null. Keep the
          // existing palette in that case so previously loaded swatches remain
          // available to the user until a concrete update arrives.
          return;
        }
        if (typeof rawPresets === 'string') {
          rawPresets = decodeSettingsPresetArray(rawPresets);
        }
        if (!Array.isArray(rawPresets)) {
          const converted = convertPresetTableToArray(rawPresets);
          if (Array.isArray(converted)) {
            rawPresets = converted;
          } else if (converted === null) {
            if (globalWindow && globalWindow.console && typeof globalWindow.console.warn === 'function') {
              globalWindow.console.warn('VehiclePartsPainting: Ignoring colorPresets payload with unexpected structure.');
            }
            return;
          }
        }
        if (!Array.isArray(rawPresets)) {
          state.colorPresets = [];
          if (state.removePresetDialog.visible) {
            closeRemovePresetDialog();
          }
          return;
        }
        const presets = [];
        for (let i = 0; i < rawPresets.length; i++) {
          const preset = sanitizePresetEntry(rawPresets[i]);
          if (preset) {
            preset.storageIndex = presets.length + 1;
            presets.push(preset);
          }
        }
        if (!presets.length && preserveExistingOnEmpty) {
          const hasExisting = Array.isArray(state.colorPresets) && state.colorPresets.length > 0;
          if (hasExisting) {
            return;
          }
        }
        state.colorPresets = presets;
        if (state.removePresetDialog.visible && state.removePresetDialog.preset) {
          const targetIndex = state.removePresetDialog.preset.storageIndex;
          const stillExists = presets.some(function (entry) { return entry.storageIndex === targetIndex; });
          if (!stillExists) {
            closeRemovePresetDialog();
          }
        }
      }

      function getPresetStyle(preset) {
        if (!preset || !preset.cssColor) { return { background: 'transparent' }; }
        return { background: preset.cssColor };
      }

      function getPresetTitle(preset) {
        if (!preset) { return ''; }
        if (preset.title) { return preset.title; }
        if (preset.name) { return preset.name; }
        return '';
      }

      function applyPresetToPaint(paint, preset) {
        if (!paint || !preset) { return; }
        const presetPaint = preset.paint && typeof preset.paint === 'object' ? preset.paint : null;
        const base = presetPaint && Array.isArray(presetPaint.baseColor) ? presetPaint.baseColor : (Array.isArray(preset.value) ? preset.value : null);
        if (!Array.isArray(base)) { return; }

        const color = ensureColorObject(paint);
        color.r = Math.round(clamp01(base[0]) * 255);
        color.g = Math.round(clamp01(base[1]) * 255);
        color.b = Math.round(clamp01(base[2]) * 255);

        const alphaSource = base[3] !== undefined ? base[3] : paint.alpha;
        paint.alpha = clamp01(alphaSource !== undefined ? alphaSource : 1);

        function applyNumericField(targetKey, primary, fallback) {
          if (typeof primary === 'number' && isFinite(primary)) {
            paint[targetKey] = clamp01(primary);
          } else if (typeof fallback === 'number' && isFinite(fallback)) {
            paint[targetKey] = clamp01(fallback);
          }
        }

        if (presetPaint) {
          applyNumericField('metallic', presetPaint.metallic, preset.metallic);
          applyNumericField('roughness', presetPaint.roughness, preset.roughness);
          applyNumericField('clearcoat', presetPaint.clearcoat, preset.clearcoat);
          applyNumericField('clearcoatRoughness', presetPaint.clearcoatRoughness, preset.clearcoatRoughness);
        } else {
          applyNumericField('metallic', preset.metallic, paint.metallic);
          applyNumericField('roughness', preset.roughness, paint.roughness);
          applyNumericField('clearcoat', preset.clearcoat, paint.clearcoat);
          applyNumericField('clearcoatRoughness', preset.clearcoatRoughness, paint.clearcoatRoughness);
        }

        syncHtmlColor(paint);
        if (colorPickerState.working === paint) {
          syncActiveHsvFromWorking();
        }
      }

      function toLuaString(str) {
        if (str === undefined || str === null) { return 'nil'; }
        return "'" + String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
      }

      const EXTENSION_AVAILABILITY_CHECK_INTERVAL_MS = 250;
      const extensionCommandQueue = [];
      let extensionCommandProcessing = false;
      let extensionReady = false;
      let extensionAvailabilityCheckInFlight = false;
      let extensionAvailabilityRetryPromise = null;
      let lastWorldReadyState = null;

      function normalizeWorldReadyState(value) {
        if (value === true) { return 1; }
        if (value === false) { return 0; }
        if (typeof value === 'number') {
          if (!isFinite(value)) { return null; }
          return value;
        }
        if (typeof value === 'string') {
          const trimmed = value.trim();
          if (!trimmed) { return null; }
          if (trimmed.toLowerCase() === 'true') { return 1; }
          if (trimmed.toLowerCase() === 'false') { return 0; }
          const parsed = Number(trimmed);
          return Number.isNaN(parsed) ? null : parsed;
        }
        return null;
      }

      function extractWorldReadyState(payload) {
        const direct = normalizeWorldReadyState(payload);
        if (direct !== null && direct !== undefined) { return direct; }
        if (!payload || typeof payload !== 'object') { return null; }
        const candidates = [
          payload.worldReadyState,
          payload.state,
          payload.newState,
          payload.value,
          payload.readyState,
          payload.worldReady
        ];
        for (let i = 0; i < candidates.length; i++) {
          const candidate = normalizeWorldReadyState(candidates[i]);
          if (candidate !== null && candidate !== undefined) {
            return candidate;
          }
        }
        return null;
      }

      const EXTENSION_LOAD_GUARD_INTERVAL_MS = 500;
      let extensionLoadGuardPromise = null;

      function clearExtensionLoadGuard() {
        if (extensionLoadGuardPromise) {
          $timeout.cancel(extensionLoadGuardPromise);
          extensionLoadGuardPromise = null;
        }
      }

      function requestExtensionLoad() {
        if (!bngApi || typeof bngApi.engineLua !== 'function') { return; }
        if (extensionLoadGuardPromise) { return; }
        bngApi.engineLua('extensions.load("freeroam_vehiclePartsPainting")');
        extensionLoadGuardPromise = $timeout(function () {
          extensionLoadGuardPromise = null;
        }, EXTENSION_LOAD_GUARD_INTERVAL_MS);
      }

      function resetExtensionIntegrationState() {
        clearExtensionAvailabilityRetry();
        clearExtensionLoadGuard();
        extensionCommandQueue.length = 0;
        extensionCommandProcessing = false;
        extensionAvailabilityCheckInFlight = false;
        extensionReady = false;
      }

      function resetUiForWorldChange() {
        $scope.$evalAsync(function () {
          if (randomizerRun) {
            state.randomizerProgress.cancelRequested = true;
            finalizeRandomizer({ skipRefresh: true, force: true });
          } else {
            resetRandomizerProgress();
          }
          state.vehicleId = null;
          state.parts = [];
          state.partsTree = [];
          state.filteredTree = [];
          state.filteredParts = [];
          state.filterResults = [];
          state.filteringActive = false;
          state.basePaints = [];
          state.originalBasePaints = [];
          $scope.basePaintEditors = [];
          $scope.editedPaints = [];
          state.selectedPartPath = null;
          state.selectedPart = null;
          state.hasUserSelectedPart = false;
          state.hoveredPartPath = null;
          state.filterText = '';
          state.expandedNodes = {};
          state.savedConfigs = [];
          state.selectedSavedConfig = null;
          state.configNameInput = '';
          state.isSavingConfig = false;
          state.isSpawningConfig = false;
          state.saveErrorMessage = null;
          state.showReplaceConfirmation = false;
          state.pendingConfigName = null;
          state.pendingSanitizedName = null;
          state.pendingExistingConfig = null;
          resetDeleteConfigDialog();
          clearPendingReplacement();
          state.removePresetDialog.visible = false;
          state.removePresetDialog.preset = null;
          state.motionWarning.moving = false;
          state.motionWarning.dialogVisible = false;
          state.motionWarning.pending = false;
          state.motionWarning.acknowledged = false;
          state.motionWarning.speed = 0;
          state.motionWarning.vehicleId = null;
          clearCustomPaintState();
          resetPartLookup();
          resetTreeNodeLookup();
          resetSavedConfigPreviewTracking();
          cancelSavedConfigRefreshTimer();
          setSelectedPart(null);
          suppressHsvSync = false;
          hsvRectDragging = false;
          colorPickerState.context = null;
          colorPickerState.index = null;
          colorPickerState.targetPaint = null;
          colorPickerState.working = null;
          colorPickerState.rectBounds = null;
          colorPickerState.visible = false;
          colorPickerState.hsv = { h: 0, s: 0, v: 1 };
          pendingLiveryEditorLaunch = null;
          clearLiveryEditorConfirmation();
          invalidateLiveryEditorSupport();
          computeFilteredParts();
        });
      }

      function performWorldReadyInitialization() {
        handleVehicleChange();
      }

      function handleWorldReadyStateChange(payload, options) {
        const nextState = extractWorldReadyState(payload);
        const force = (payload && typeof payload === 'object' && payload.forceReinitialize === true)
          || (options && options.forceOnReady === true);
        if (nextState === null || nextState === undefined) { return; }
        if (nextState !== 1) {
          lastWorldReadyState = nextState;
          if (nextState === 0) {
            resetExtensionIntegrationState();
          }
          return;
        }
        if (!force && lastWorldReadyState === 1) {
          lastWorldReadyState = 1;
          return;
        }
        lastWorldReadyState = 1;
        performWorldReadyInitialization();
      }

      function registerWorldReadyListener(eventName, options) {
        if (!eventName) { return; }
        $scope.$on(eventName, function (event, data) {
          handleWorldReadyStateChange(data, options);
        });
      }

      function clearExtensionAvailabilityRetry() {
        if (extensionAvailabilityRetryPromise) {
          $timeout.cancel(extensionAvailabilityRetryPromise);
          extensionAvailabilityRetryPromise = null;
        }
      }

      function processExtensionCommandQueue() {
        if (!extensionCommandQueue.length) { return; }
        if (extensionCommandProcessing) { return; }

        extensionCommandProcessing = true;
        const command = extensionCommandQueue.shift();
        const script = '(function() ' +
          'local available = freeroam_vehiclePartsPainting ~= nil ' +
          'if available then ' + command + ' end ' +
          'return available ' +
        'end)()';

        bngApi.engineLua(script, function (result) {
          const available = interpretLuaBoolean(result);
          extensionReady = !!available;

          if (!extensionReady) {
            extensionCommandQueue.unshift(command);
            extensionCommandProcessing = false;
            requestExtensionLoad();
            scheduleExtensionAvailabilityCheck();
            return;
          }

          extensionCommandProcessing = false;
          if (extensionCommandQueue.length) {
            processExtensionCommandQueue();
          }
        });
      }

      function scheduleExtensionAvailabilityCheck() {
        if (extensionReady) { return; }
        if (!extensionCommandQueue.length) { return; }
        if (extensionAvailabilityCheckInFlight) { return; }
        if (extensionAvailabilityRetryPromise) { return; }

        extensionAvailabilityRetryPromise = $timeout(function () {
          extensionAvailabilityRetryPromise = null;
          checkExtensionAvailability();
        }, EXTENSION_AVAILABILITY_CHECK_INTERVAL_MS);
      }

      function checkExtensionAvailability() {
        if (!extensionCommandQueue.length) { return; }
        if (extensionAvailabilityCheckInFlight) { return; }

        extensionAvailabilityCheckInFlight = true;
        bngApi.engineLua('freeroam_vehiclePartsPainting ~= nil', function (result) {
          extensionAvailabilityCheckInFlight = false;
          const available = interpretLuaBoolean(result);
          if (available) {
            markExtensionAvailable();
            processExtensionCommandQueue();
            return;
          }

          requestExtensionLoad();
          scheduleExtensionAvailabilityCheck();
        });
      }

      function markExtensionAvailable() {
        if (extensionReady) {
          if (!extensionCommandProcessing && extensionCommandQueue.length) {
            processExtensionCommandQueue();
          }
          return;
        }

        extensionReady = true;
        clearExtensionAvailabilityRetry();
        clearExtensionLoadGuard();
        if (!extensionCommandProcessing && extensionCommandQueue.length) {
          processExtensionCommandQueue();
        }
      }

      function enqueueExtensionCommand(command) {
        if (typeof command !== 'string') { return; }
        const normalized = command.trim();
        if (!normalized) { return; }

        extensionCommandQueue.push(normalized);
        if (extensionReady) {
          processExtensionCommandQueue();
        } else {
          checkExtensionAvailability();
        }
      }

      function sendExtensionCommand(command) {
        enqueueExtensionCommand(command);
      }

      function sendUiMessage(messageText) {
        if (messageText === undefined || messageText === null) { return; }
        const text = String(messageText);
        if (!text) { return; }
        const command = 'ui_message(' + toLuaString(text) + ', 5, ' + toLuaString(LIVERY_EDITOR_MESSAGE_CATEGORY) + ')';
        bngApi.engineLua(command);
      }

      function clearLiveryEditorConfirmation() {
        if (state.liveryEditorConfirmation) {
          state.liveryEditorConfirmation.visible = false;
        }
        pendingLiveryEditorLaunch = null;
      }

      function showLiveryEditorConfirmation(callback) {
        pendingLiveryEditorLaunch = (typeof callback === 'function') ? callback : null;
        if (state.liveryEditorConfirmation) {
          state.liveryEditorConfirmation.visible = true;
        }
      }

      function setLiveryEditorSupported(value) {
        if (value === null || value === undefined) {
          state.liveryEditorSupported = null;
          return;
        }
        state.liveryEditorSupported = !!value;
      }

      function invalidateLiveryEditorSupport() {
        liverySupportRequestToken++;
        liverySupportActiveRequestId = null;
        setLiveryEditorSupported(null);
      }

      function refreshLiveryEditorSupport() {
        if (!state.vehicleId) {
          invalidateLiveryEditorSupport();
          return;
        }

        if (liverySupportActiveRequestId !== null) {
          return;
        }

        const requestId = ++liverySupportRequestToken;
        liverySupportActiveRequestId = requestId;
        setLiveryEditorSupported(null);
        requestDynamicDecalSupport(function (supported) {
          if (liverySupportActiveRequestId !== requestId) { return; }
          $scope.$evalAsync(function () {
            if (liverySupportActiveRequestId !== requestId) { return; }
            liverySupportActiveRequestId = null;
            setLiveryEditorSupported(!!supported);
          });
        });
      }

      function interpretLuaBoolean(value) {
        if (value === true) { return true; }
        if (value === false || value === null || value === undefined) { return false; }
        if (typeof value === 'number') { return value !== 0; }
        if (typeof value === 'string') {
          const normalized = value.trim().toLowerCase();
          if (!normalized || normalized === 'false' || normalized === 'nil' || normalized === '0') { return false; }
          return true;
        }
        return !!value;
      }

      function requestDynamicDecalSupport(callback) {
        const command = `(function()
  local veh = be:getPlayerVehicle(0)
  if veh == nil then return false end
  local hasPart = extensions.core_vehicle_partmgmt.hasAvailablePart(veh.JBeam .. "_skin_dynamicTextures")
  if hasPart == nil then return false end
  return hasPart
end)()`;
        bngApi.engineLua(command, function (result) {
          if (typeof callback !== 'function') { return; }
          try {
            callback(interpretLuaBoolean(result));
          } catch (err) {
            if (globalWindow && globalWindow.console && typeof globalWindow.console.error === 'function') {
              globalWindow.console.error('VehiclePartsPainting: Livery support callback failed.', err);
            }
          }
        });
      }

      function applyUserPaintPresets(presets) {
        const storage = serializeColorPresetsForStorage(presets);
        const encoded = JSON.stringify(storage);
        const command = 'settings.setState({ userPaintPresets = ' + toLuaString(encoded) + ' })';
        bngApi.engineLua(command);
      }

      function getPaintByContext(context, index) {
        if (context === 'base') {
          return Array.isArray($scope.basePaintEditors) && index != null ? $scope.basePaintEditors[index] || null : null;
        }
        if (context === 'part') {
          return Array.isArray($scope.editedPaints) && index != null ? $scope.editedPaints[index] || null : null;
        }
        return null;
      }

      function clearActiveColorTarget() {
        stopHsvRectDrag();
        colorPickerState.context = null;
        colorPickerState.index = null;
        colorPickerState.targetPaint = null;
        colorPickerState.working = null;
        colorPickerState.visible = false;
        colorPickerState.hsv.h = 0;
        colorPickerState.hsv.s = 0;
        colorPickerState.hsv.v = 1;
        colorPickerState.rectBounds = null;
      }

      function syncActiveHsvFromWorking() {
        const working = colorPickerState.working;
        if (!working) { return; }
        const color = ensureColorObject(working);
        const hsv = rgbToHsvColor(color.r, color.g, color.b);
        colorPickerState.hsv.h = hsv.h;
        colorPickerState.hsv.s = hsv.s;
        colorPickerState.hsv.v = hsv.v;
      }

      function setActiveColorTarget(context, index) {
        const paint = getPaintByContext(context, index);
        if (!paint) {
          clearActiveColorTarget();
          return;
        }
        stopHsvRectDrag();
        colorPickerState.context = context;
        colorPickerState.index = index;
        colorPickerState.targetPaint = paint;
        syncHtmlColor(paint);
        colorPickerState.working = createPickerWorkingPaint(paint);
        colorPickerState.visible = !!colorPickerState.working;
        syncActiveHsvFromWorking();
      }

      function refreshActiveColorTarget() {
        if (colorPickerState.context === null || colorPickerState.index === null) { return; }
        const paint = getPaintByContext(colorPickerState.context, colorPickerState.index);
        if (!paint) {
          clearActiveColorTarget();
          return;
        }
        if (colorPickerState.targetPaint !== paint) {
          colorPickerState.targetPaint = paint;
          if (!colorPickerState.visible) {
            colorPickerState.working = createPickerWorkingPaint(paint);
            syncActiveHsvFromWorking();
          }
        }
        syncHtmlColor(paint);
      }

      function handlePaintReplacement(context, index) {
        if (colorPickerState.context !== context || colorPickerState.index !== index) { return; }
        refreshActiveColorTarget();
      }

      function applyActiveHsv() {
        const paint = colorPickerState.working;
        if (!paint) { return; }
        suppressHsvSync = true;
        const hsv = colorPickerState.hsv;
        const rgb = hsvToRgbColor(hsv.h, hsv.s, hsv.v);
        const color = ensureColorObject(paint);
        color.r = rgb.r;
        color.g = rgb.g;
        color.b = rgb.b;
        syncHtmlColor(paint);
        $scope.$evalAsync(function () {
          suppressHsvSync = false;
        });
      }

      function applyWorkingPaintToTarget() {
        const working = colorPickerState.working;
        const target = colorPickerState.targetPaint;
        if (!working || !target) { return; }
        const sourceColor = sanitizeColor(working);
        const targetColor = ensureColorObject(target);
        targetColor.r = sourceColor.r;
        targetColor.g = sourceColor.g;
        targetColor.b = sourceColor.b;
        target.alpha = clamp01(working.alpha);
        target.metallic = clamp01(working.metallic);
        target.roughness = clamp01(working.roughness);
        target.clearcoat = clamp01(working.clearcoat);
        target.clearcoatRoughness = clamp01(working.clearcoatRoughness);
        syncHtmlColor(target);
      }

      function updateHsvFromClientPosition(clientX, clientY) {
        if (!colorPickerState.working || !colorPickerState.rectBounds) { return; }
        const rect = colorPickerState.rectBounds;
        const width = rect.width || (rect.right - rect.left);
        const height = rect.height || (rect.bottom - rect.top);
        if (!width || !height) { return; }
        const ratioX = clamp01((clientX - rect.left) / width);
        const ratioY = clamp01((clientY - rect.top) / height);
        colorPickerState.hsv.s = ratioX;
        colorPickerState.hsv.v = clamp01(1 - ratioY);
        applyActiveHsv();
      }

      function stopHsvRectDrag() {
        if (!hsvRectDragging) { return; }
        hsvRectDragging = false;
        colorPickerState.rectBounds = null;
        if (globalWindow) {
          globalWindow.removeEventListener('mousemove', handleHsvRectMouseMove);
          globalWindow.removeEventListener('mouseup', handleHsvRectMouseUp);
        }
      }

      function handleHsvRectMouseMove(event) {
        if (!hsvRectDragging) { return; }
        if (event && typeof event.preventDefault === 'function') { event.preventDefault(); }
        updateHsvFromClientPosition(event.clientX, event.clientY);
        if (!$scope.$$phase) {
          $scope.$applyAsync();
        }
      }

      function handleHsvRectMouseUp(event) {
        if (event && typeof event.preventDefault === 'function') { event.preventDefault(); }
        updateHsvFromClientPosition(event.clientX, event.clientY);
        if (!$scope.$$phase) {
          $scope.$applyAsync();
        }
        stopHsvRectDrag();
      }

      function sanitizeConfigFileName(name) {
        if (typeof name !== 'string') { return null; }
        let sanitized = name.replace(/[<>:"/\\|?*]/g, '_');
        sanitized = sanitized.replace(/\s+/g, ' ').trim();
        return sanitized ? sanitized : null;
      }

      function resolveExistingConfig(name) {
        const sanitized = sanitizeConfigFileName(name);
        if (!sanitized) { return { sanitized: null, existing: null }; }
        const lower = sanitized.toLowerCase();
        const configs = Array.isArray(state.savedConfigs) ? state.savedConfigs : [];
        for (let i = 0; i < configs.length; i++) {
          const cfg = configs[i];
          if (!cfg) { continue; }
          const candidate = typeof cfg.fileName === 'string' ? cfg.fileName.trim() : '';
          if (candidate && candidate.toLowerCase() === lower) {
            return { sanitized: sanitized, existing: cfg };
          }
        }
        return { sanitized: sanitized, existing: null };
      }

      function clearPendingReplacement() {
        state.showReplaceConfirmation = false;
        state.pendingConfigName = null;
        state.pendingSanitizedName = null;
        state.pendingExistingConfig = null;
      }

      function resetDeleteConfigDialog() {
        state.deleteConfigDialog.visible = false;
        state.deleteConfigDialog.config = null;
        state.deleteConfigDialog.isDeleting = false;
      }

      function coerceBooleanFlag(value, truthyAliases, falsyAliases) {
        if (value === true) { return true; }
        if (value === false) { return false; }

        if (typeof value === 'number') {
          if (!isFinite(value)) { return null; }
          if (value === 0) { return false; }
          return true;
        }

        if (typeof value === 'string') {
          const normalized = value.trim().toLowerCase();
          if (!normalized) { return null; }
          if (truthyAliases && truthyAliases.indexOf(normalized) !== -1) { return true; }
          if (falsyAliases && falsyAliases.indexOf(normalized) !== -1) { return false; }
          if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'y' || normalized === 'on') {
            return true;
          }
          if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'n' || normalized === 'off') {
            return false;
          }
        }

        return null;
      }

      function buildConfigPreviewSrc(path, signature) {
        if (typeof path !== 'string') { return null; }
        let normalized = path.trim();
        if (!normalized) { return null; }
        normalized = normalized.replace(/\\/g, '/');

        let result = null;

        if (/^(?:[a-z]+:)?\/\//i.test(normalized) || normalized.startsWith('data:') || normalized.startsWith('blob:')) {
          result = normalized;
        } else {
          let candidate = normalized;
          if (bngApi && typeof bngApi.resourceUrl === 'function') {
            try {
              const resolved = bngApi.resourceUrl(candidate);
              if (resolved) {
                result = resolved;
              }
            } catch (err) { /* ignore resolution errors */ }
          }

          if (!result) {
            if (candidate.charAt(0) === '/') {
              result = candidate;
            } else {
              result = '/' + candidate.replace(/^\/+/, '');
            }
          }
        }

        if (!result) { return null; }

        if (signature) {
          const separator = result.indexOf('?') === -1 ? '?' : '&';
          result = result + separator + 'v=' + encodeURIComponent(signature);
        }

        return result;
      }

      function hasConfigPreview(config) {
        if (!config || typeof config !== 'object') { return false; }
        return typeof config.previewImage === 'string' && config.previewImage.trim() !== '';
      }

      function resolveConfigPreviewPath(config) {
        if (!config || typeof config !== 'object') { return null; }
        if (hasConfigPreview(config)) { return config.previewImage; }
        return DEFAULT_CONFIG_PREVIEW_IMAGE;
      }

      function isConfigDeletable(config) {
        if (!config || typeof config !== 'object') { return false; }

        const allowDeleteFlag = coerceBooleanFlag(config.allowDelete);
        const deletableFlag = coerceBooleanFlag(config.isDeletable);
        if (allowDeleteFlag === false || deletableFlag === false) {
          return false;
        }

        const playerFlag = coerceBooleanFlag(config.player, ['player', 'user', 'local']);
        if (playerFlag === true) {
          return true;
        }
        if (playerFlag === false) {
          return false;
        }

        const userFlag = coerceBooleanFlag(config.isUserConfig, ['player', 'user', 'local']);
        if (userFlag === true) {
          return true;
        }
        if (userFlag === false) {
          return false;
        }

        const legacyUserFlag = coerceBooleanFlag(config.userConfig, ['player', 'user', 'local']);
        if (legacyUserFlag === true) {
          return true;
        }
        if (legacyUserFlag === false) {
          return false;
        }

        const userPropertyFlag = coerceBooleanFlag(config.user, ['player', 'user', 'local']);
        if (userPropertyFlag === true) {
          return true;
        }
        if (userPropertyFlag === false) {
          return false;
        }

        return false;
      }

      function performSaveConfiguration(name, options) {
        options = options || {};
        const replaceTarget = options.replaceTarget || null;
        const sanitizedName = options.sanitizedName || sanitizeConfigFileName(name);
        clearPendingReplacement();
        state.saveErrorMessage = null;
        state.isSavingConfig = true;
        resetSavedConfigPreviewTracking();
        if (replaceTarget) {
          markSavedConfigPreviewForRefresh(replaceTarget);
        }
        if (sanitizedName) {
          queueSavedConfigPreviewByName(sanitizedName);
        }
        scheduleSavedConfigRefresh(SAVED_CONFIG_FAST_REFRESH_INTERVAL_MS, true);
        const command = 'freeroam_vehiclePartsPainting.saveCurrentConfiguration(' + toLuaString(name) + ')';
        sendExtensionCommand(command);
      }

      function createViewPaint(paint) {
        paint = paint || {};
        const base = Array.isArray(paint.baseColor) ? paint.baseColor : [];
        const color = {
          r: Math.round(clamp01(typeof base[0] === 'number' ? base[0] : 1) * 255),
          g: Math.round(clamp01(typeof base[1] === 'number' ? base[1] : 1) * 255),
          b: Math.round(clamp01(typeof base[2] === 'number' ? base[2] : 1) * 255)
        };
        const viewPaint = {
          color: color,
          alpha: typeof base[3] === 'number' ? clamp01(base[3]) : 1,
          metallic: clamp01(paint.metallic),
          roughness: clamp01(paint.roughness),
          clearcoat: clamp01(paint.clearcoat),
          clearcoatRoughness: clamp01(paint.clearcoatRoughness)
        };
        syncHtmlColor(viewPaint);
        return viewPaint;
      }

      function convertPaintsToView(paints) {
        const view = [];
        if (Array.isArray(paints)) {
          for (let i = 0; i < Math.min(3, paints.length); i++) {
            view.push(createViewPaint(paints[i]));
          }
        }
        if (!view.length && state.basePaints.length) {
          return convertPaintsToView(state.basePaints);
        }
        while (view.length && view.length < 3) {
          view.push(angular.copy(view[view.length - 1]));
        }
        return view;
      }

      function viewToPaints(viewPaints) {
        const paints = [];
        if (!Array.isArray(viewPaints)) { return paints; }
        for (let i = 0; i < viewPaints.length; i++) {
          const view = viewPaints[i];
          if (!view) { continue; }
          const color = sanitizeColor(view);
          paints.push({
            baseColor: [
              clamp01(color.r / 255),
              clamp01(color.g / 255),
              clamp01(color.b / 255),
              clamp01(view.alpha)
            ],
            metallic: clamp01(view.metallic),
            roughness: clamp01(view.roughness),
            clearcoat: clamp01(view.clearcoat),
            clearcoatRoughness: clamp01(view.clearcoatRoughness)
          });
        }
        return paints;
      }

      function clonePaint(paint) {
        if (!paint || typeof paint !== 'object') { return null; }
        const baseColor = Array.isArray(paint.baseColor) ? paint.baseColor : [];
        const clone = {
          baseColor: [
            clamp01(baseColor[0] !== undefined ? baseColor[0] : 1),
            clamp01(baseColor[1] !== undefined ? baseColor[1] : 1),
            clamp01(baseColor[2] !== undefined ? baseColor[2] : 1),
            clamp01(baseColor[3] !== undefined ? baseColor[3] : 1)
          ],
          metallic: clamp01(paint.metallic !== undefined ? paint.metallic : 0),
          roughness: clamp01(paint.roughness !== undefined ? paint.roughness : 0),
          clearcoat: clamp01(paint.clearcoat !== undefined ? paint.clearcoat : 0),
          clearcoatRoughness: clamp01(paint.clearcoatRoughness !== undefined ? paint.clearcoatRoughness : 0)
        };

        const reservedKeys = {
          baseColor: true,
          metallic: true,
          roughness: true,
          clearcoat: true,
          clearcoatRoughness: true
        };
        if (paint && typeof paint === 'object') {
          Object.keys(paint).forEach(function (key) {
            if (reservedKeys[key]) { return; }
            const value = paint[key];
            if (Array.isArray(value)) {
              clone[key] = value.slice();
            } else if (value && typeof value === 'object') {
              clone[key] = Object.assign({}, value);
            } else {
              clone[key] = value;
            }
          });
        }

        return clone;
      }

      function clonePaints(paints) {
        if (!Array.isArray(paints)) { return []; }
        const result = [];
        for (let i = 0; i < paints.length; i++) {
          const clone = clonePaint(paints[i]);
          if (clone) {
            result.push(clone);
          }
        }
        return result;
      }

      function createDefaultPaintTemplate() {
        return {
          baseColor: [1, 1, 1, 1],
          metallic: 0,
          roughness: 0,
          clearcoat: 0,
          clearcoatRoughness: 0
        };
      }

      const GOLDEN_RATIO_CONJUGATE = 0.6180339887498948;
      let randomizerHueSeed = Math.random();

      function hueToChannel(p, q, t) {
        if (t < 0) { t += 1; }
        if (t > 1) { t -= 1; }
        if (t < (1 / 6)) { return p + (q - p) * 6 * t; }
        if (t < (1 / 2)) { return q; }
        if (t < (2 / 3)) { return p + (q - p) * ((2 / 3) - t) * 6; }
        return p;
      }

      function hslToRgbNormalized(hueDegrees, saturation, lightness) {
        const normalizedHue = ((hueDegrees % 360) + 360) % 360 / 360;
        const s = clamp01(saturation);
        const l = clamp01(lightness);

        if (s === 0) {
          return [l, l, l];
        }

        const q = l < 0.5 ? l * (1 + s) : l + s - (l * s);
        const p = (2 * l) - q;

        const r = hueToChannel(p, q, normalizedHue + (1 / 3));
        const g = hueToChannel(p, q, normalizedHue);
        const b = hueToChannel(p, q, normalizedHue - (1 / 3));

        return [clamp01(r), clamp01(g), clamp01(b)];
      }

      function pickColorProfile() {
        const roll = Math.random();

        if (roll < 0.35) {
          return {
            saturationMin: 0.75,
            saturationMax: 1,
            lightnessMin: 0.42,
            lightnessMax: 0.6
          };
        }

        if (roll < 0.62) {
          return {
            saturationMin: 0.5,
            saturationMax: 0.78,
            lightnessMin: 0.65,
            lightnessMax: 0.84
          };
        }

        if (roll < 0.82) {
          return {
            saturationMin: 0.65,
            saturationMax: 0.95,
            lightnessMin: 0.24,
            lightnessMax: 0.42
          };
        }

        return {
          saturationMin: 0.08,
          saturationMax: 0.35,
          lightnessMin: 0.28,
          lightnessMax: 0.78
        };
      }

      function generateDiverseRandomColor() {
        randomizerHueSeed = (randomizerHueSeed + GOLDEN_RATIO_CONJUGATE) % 1;
        const hue = randomizerHueSeed * 360;
        const profile = pickColorProfile();
        const saturation = profile.saturationMin + (Math.random() * (profile.saturationMax - profile.saturationMin));
        const lightness = profile.lightnessMin + (Math.random() * (profile.lightnessMax - profile.lightnessMin));
        return hslToRgbNormalized(hue, saturation, lightness);
      }

      function createRandomizedPaintsForPart(part) {
        const templateCandidates = [];
        if (part) {
          templateCandidates.push(part.customPaints, part.currentPaints, part.paints);
        }
        templateCandidates.push(state.basePaints);

        let template = [];
        for (let i = 0; i < templateCandidates.length; i++) {
          const candidate = templateCandidates[i];
          if (Array.isArray(candidate) && candidate.length) {
            template = candidate;
            break;
          }
        }

        const baseFallback = Array.isArray(state.basePaints) && state.basePaints.length ? state.basePaints : null;
        let count = template.length;
        if (!count && baseFallback) {
          count = baseFallback.length;
        }
        if (!count) {
          count = 3;
        }
        count = Math.max(1, Math.min(3, count));

        const paints = [];
        for (let i = 0; i < count; i++) {
          let source = template[i] || null;
          if (!source && template.length) {
            source = template[template.length - 1];
          }
          if (!source && baseFallback) {
            source = baseFallback[Math.min(i, baseFallback.length - 1)];
          }

          let clone = clonePaint(source);
          if (!clone) {
            clone = createDefaultPaintTemplate();
          }

          const baseColor = Array.isArray(clone.baseColor) ? clone.baseColor : [];
          const alpha = typeof baseColor[3] === 'number' ? clamp01(baseColor[3]) : 1;
          const randomizedColor = generateDiverseRandomColor();
          clone.baseColor = [
            randomizedColor[0],
            randomizedColor[1],
            randomizedColor[2],
            alpha
          ];

          paints.push(clone);
        }

        return paints;
      }

      function resetRandomizerProgress() {
        const progress = state.randomizerProgress;
        progress.active = false;
        progress.visible = false;
        progress.cancelRequested = false;
        progress.total = 0;
        progress.processedCount = 0;
        progress.currentIndex = 0;
        progress.currentPartLabel = '';
        progress.currentPartPath = null;
      }

      function completeRandomizerFinalize(run) {
        if (!run) { return; }
        if (run.pendingPromise) {
          $timeout.cancel(run.pendingPromise);
          run.pendingPromise = null;
        }

        run.awaitingResult = false;
        run.activeTask = null;

        if (run.updatedAny && !run.skipRefresh) {
          refreshCustomBadgeVisibility();
          computeFilteredParts();
        }

        resetRandomizerProgress();
        randomizerRun = null;
      }

      function finalizeRandomizer(options) {
        if (!randomizerRun) {
          resetRandomizerProgress();
          return;
        }

        const run = randomizerRun;
        if (options && options.skipRefresh) {
          run.skipRefresh = true;
        }

        if (options && options.force) {
          run.finishing = true;
          completeRandomizerFinalize(run);
          return;
        }

        if (run.finishing) {
          if (!run.awaitingResult) {
            completeRandomizerFinalize(run);
          }
          return;
        }

        run.finishing = true;

        if (run.awaitingResult) {
          return;
        }

        completeRandomizerFinalize(run);
      }

      function normalizeRandomizerString(value) {
        if (typeof value !== 'string') { return null; }
        const trimmed = value.trim();
        if (!trimmed) { return null; }
        return trimmed.toLowerCase();
      }

      function randomizerResultMatchesTask(result, task) {
        if (!task) { return false; }
        const taskPath = normalizeRandomizerString(task.partPath);
        const taskName = normalizeRandomizerString(task.partName);
        const taskSlot = normalizeRandomizerString(task.slotPath);

        const resultPath = normalizeRandomizerString(result.partPath || result.path);
        const resultName = normalizeRandomizerString(result.partName || result.name);
        const resultSlot = normalizeRandomizerString(result.slotPath || result.slot || result.slotName);

        if (taskPath && resultPath && taskPath === resultPath) { return true; }
        if (taskName && resultName && taskName === resultName) { return true; }
        if (taskSlot && resultSlot && taskSlot === resultSlot) { return true; }

        return false;
      }

      function scheduleNextRandomizerStep() {
        if (!randomizerRun) { return; }
        if (randomizerRun.pendingPromise) {
          $timeout.cancel(randomizerRun.pendingPromise);
          randomizerRun.pendingPromise = null;
        }
        randomizerRun.pendingPromise = $timeout(function () {
          if (!randomizerRun) { return; }
          randomizerRun.pendingPromise = null;
          processRandomizerStep();
        }, RANDOMIZER_STEP_DELAY_MS);
      }

      function handleRandomizerApplyResult(data) {
        if (!randomizerRun || !state.randomizerProgress.active) { return; }

        const run = randomizerRun;
        if (!run.awaitingResult || !run.activeTask) { return; }

        let vehicleId = data && data.vehicleId;
        if (vehicleId !== undefined && vehicleId !== null && vehicleId !== false) {
          const numericVehicleId = Number(vehicleId);
          if (!Number.isNaN(numericVehicleId)) {
            vehicleId = numericVehicleId;
          }
        }
        if (state.vehicleId !== null && state.vehicleId !== undefined && state.vehicleId !== false) {
          if (vehicleId !== undefined && vehicleId !== null && vehicleId !== false && vehicleId !== state.vehicleId) {
            return;
          }
        }

        if (!data || typeof data !== 'object') {
          return;
        }

        const normalized = data;
        if (!randomizerResultMatchesTask(normalized, run.activeTask)) {
          return;
        }

        run.awaitingResult = false;
        run.activeTask = null;

        const successValue = normalized.success;
        const wasSuccessful = successValue === true || successValue === 'true' || successValue === 1;
        if (!wasSuccessful && normalized.errorMessage && globalWindow && globalWindow.console && typeof globalWindow.console.warn === 'function') {
          globalWindow.console.warn('VehiclePartsPainting: Part paint application failed during randomize operation.', normalized);
        }

        run.current++;
        const progress = state.randomizerProgress;
        progress.processedCount = Math.min(run.current, progress.total || run.current);

        if (run.finishing || progress.cancelRequested || run.current >= run.tasks.length) {
          finalizeRandomizer();
          return;
        }

        scheduleNextRandomizerStep();
      }

      function processRandomizerStep() {
        const run = randomizerRun;
        if (!run) { return; }

        if (run.finishing) {
          finalizeRandomizer();
          return;
        }

        if (run.awaitingResult) {
          return;
        }

        const progress = state.randomizerProgress;
        if (progress.cancelRequested) {
          finalizeRandomizer();
          return;
        }

        if (run.current >= run.tasks.length) {
          finalizeRandomizer();
          return;
        }

        const task = run.tasks[run.current];
        run.activeTask = task;
        progress.currentIndex = run.current;
        progress.currentPartLabel = task.displayName || 'Part';
        progress.currentPartPath = task.partPath || null;

        const part = findPartByPath(task.partPath);
        const paints = createRandomizedPaintsForPart(part);

        let commandQueued = false;
        if (Array.isArray(paints) && paints.length) {
          const updatedLocally = updateLocalPartPaintState(task.partPath, paints, true);
          if (updatedLocally) {
            run.updatedAny = true;
            const payload = {
              partPath: task.partPath,
              partName: task.partName || null,
              slotPath: task.slotPath || null,
              paints: paints
            };
            sendExtensionCommand('freeroam_vehiclePartsPainting.applyPartPaintJson(' + toLuaString(JSON.stringify(payload)) + ')');
            commandQueued = true;
          }
        }

        if (commandQueued) {
          run.awaitingResult = true;
          return;
        }

        run.activeTask = null;
        run.current++;
        progress.processedCount = Math.min(run.current, progress.total || run.current);

        if (run.finishing || progress.cancelRequested || run.current >= run.tasks.length) {
          finalizeRandomizer();
          return;
        }

        scheduleNextRandomizerStep();
      }

      function beginRandomizerRun(tasks) {
        if (!Array.isArray(tasks) || !tasks.length) { return; }
        const progress = state.randomizerProgress;

        progress.active = true;
        progress.visible = true;
        progress.cancelRequested = false;
        progress.total = tasks.length;
        progress.processedCount = 0;
        progress.currentIndex = 0;
        progress.currentPartLabel = '';
        progress.currentPartPath = null;

        randomizerRun = {
          tasks: tasks,
          current: 0,
          pendingPromise: null,
          updatedAny: false,
          finishing: false,
          skipRefresh: false,
          awaitingResult: false,
          activeTask: null
        };

        processRandomizerStep();
      }

      function syncBasePaintEditorsFromState() {
        if (!Array.isArray(state.basePaints) || !state.basePaints.length) {
          $scope.basePaintEditors = [];
          if (colorPickerState.context === 'base') {
            clearActiveColorTarget();
          }
          return;
        }
        $scope.basePaintEditors = convertPaintsToView(state.basePaints);
        refreshActiveColorTarget();
      }

      function getBasePaintEditorPaints() {
        return viewToPaints($scope.basePaintEditors);
      }

      function updatePartsWithBasePaint(basePaints) {
        if (!Array.isArray(state.parts) || !state.parts.length) { return; }
        const baseClone = clonePaints(basePaints);
        const hasBase = baseClone.length > 0;
        let changed = false;
        for (let i = 0; i < state.parts.length; i++) {
          const part = state.parts[i];
          if (!part || part.hasCustomPaint) { continue; }
          const updatedPart = Object.assign({}, part, {
            hasCustomPaint: false,
            customPaints: null,
            currentPaints: hasBase ? clonePaints(baseClone) : []
          });
          applyPartReplacement(updatedPart, i);
          changed = true;
        }
        if (changed) {
          computeFilteredParts();
        }
      }

      function applyBasePaintsLocally(paints) {
        const previousBase = Array.isArray(state.basePaints) ? clonePaints(state.basePaints) : [];
        const baseClone = clonePaints(paints);
        if (!Array.isArray(state.originalBasePaints) || !state.originalBasePaints.length) {
          state.originalBasePaints = previousBase;
        }
        state.basePaints = baseClone;
        syncBasePaintEditorsFromState();
        updatePartsWithBasePaint(baseClone);
        refreshCustomBadgeVisibility();
      }

      syncBasePaintEditorsFromState();

      function resetPartLookup() {
        partLookup = Object.create(null);
        partIndexLookup = Object.create(null);
      }

      function registerPart(part, index) {
        if (!part || typeof part !== 'object' || !part.partPath) { return; }
        const path = part.partPath;
        partLookup[path] = part;
        if (typeof index === 'number' && index >= 0) {
          partIndexLookup[path] = index;
        }
      }

      function rebuildPartLookup() {
        resetPartLookup();
        if (!Array.isArray(state.parts)) { return; }
        for (let i = 0; i < state.parts.length; i++) {
          registerPart(state.parts[i], i);
        }
      }

      function findPartIndex(partPath) {
        if (!partPath) { return -1; }
        const stored = partIndexLookup[partPath];
        const partsArray = Array.isArray(state.parts) ? state.parts : null;
        if (typeof stored === 'number' && stored >= 0 && partsArray && partsArray[stored] && partsArray[stored].partPath === partPath) {
          return stored;
        }
        if (!partsArray) { return -1; }
        for (let i = 0; i < partsArray.length; i++) {
          const candidate = partsArray[i];
          if (candidate && candidate.partPath === partPath) {
            registerPart(candidate, i);
            return i;
          }
        }
        return -1;
      }

      function getPartEntry(partPath) {
        if (!partPath) { return { part: null, index: -1 }; }
        const partsArray = Array.isArray(state.parts) ? state.parts : null;
        let index = findPartIndex(partPath);
        let part = null;
        if (index !== -1 && partsArray) {
          part = partsArray[index];
        }
        if (!part) {
          part = partLookup[partPath] || null;
        }
        if (!part && state.selectedPart && state.selectedPart.partPath === partPath) {
          part = state.selectedPart;
        }
        if (part && index === -1 && partsArray) {
          index = findPartIndex(partPath);
          if (index !== -1 && partsArray[index]) {
            part = partsArray[index];
          }
        }
        return { part: part, index: index };
      }

      function clearCustomPaintState() {
        customPaintStateByPath = Object.create(null);
      }

      function setCustomPaintState(path, value) {
        if (!path) { return false; }
        const normalized = !!value;
        if (customPaintStateByPath[path] === normalized) { return false; }
        customPaintStateByPath[path] = normalized;
        return true;
      }

      function getCustomPaintState(path) {
        if (!path) { return false; }
        const value = customPaintStateByPath[path];
        if (value === undefined) { return false; }
        return !!value;
      }

      function resetTreeNodeLookup() {
        treeNodesByPath = Object.create(null);
      }

      function registerTreeNode(part, node) {
        if (!node || !part || !part.partPath) { return; }
        const path = part.partPath;
        if (!treeNodesByPath[path]) {
          treeNodesByPath[path] = [];
        }
        if (treeNodesByPath[path].indexOf(node) === -1) {
          treeNodesByPath[path].push(node);
        }
      }

      function indexTreeNodes(nodes) {
        if (!Array.isArray(nodes)) { return; }
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          if (!node || !node.part) { continue; }
          registerTreeNode(node.part, node);
          if (Array.isArray(node.children) && node.children.length) {
            indexTreeNodes(node.children);
          }
        }
      }

      function rebuildPartsTreeWithIndex(parts) {
        const tree = buildPartsTree(parts);
        resetTreeNodeLookup();
        indexTreeNodes(tree);
        return tree;
      }

      function markPartsTreeDirty() {
        partsTreeDirty = true;
      }

      function rebuildCurrentPartsTree() {
        state.partsTree = rebuildPartsTreeWithIndex(state.parts);
        partsTreeDirty = false;
      }

      function ensurePartsTreeCurrent() {
        if (!partsTreeDirty) { return; }
        rebuildCurrentPartsTree();
      }

      function syncTreeNodesWithPart(part) {
        if (!part || !part.partPath) { return; }
        const nodes = treeNodesByPath[part.partPath];
        if (!Array.isArray(nodes)) { return; }
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          if (node) {
            node.part = part;
          }
        }
      }

      function applyPartReplacement(part, index, options) {
        if (!part || !part.partPath) { return; }
        options = options || {};
        let resolvedIndex = typeof index === 'number' && index >= 0 ? index : -1;
        const partsArray = Array.isArray(state.parts) ? state.parts : null;
        if (resolvedIndex === -1 && partsArray) {
          resolvedIndex = findPartIndex(part.partPath);
        }
        if (partsArray && resolvedIndex >= 0 && resolvedIndex < partsArray.length) {
          partsArray[resolvedIndex] = part;
          partIndexLookup[part.partPath] = resolvedIndex;
        }
        registerPart(part, resolvedIndex);
        syncTreeNodesWithPart(part);
        if (Array.isArray(state.filteredParts)) {
          for (let i = 0; i < state.filteredParts.length; i++) {
            const filteredPart = state.filteredParts[i];
            if (filteredPart && filteredPart.partPath === part.partPath) {
              state.filteredParts[i] = part;
            }
          }
        }
        if (state.selectedPart && state.selectedPart.partPath === part.partPath) {
          state.selectedPart = part;
          if (options.updateEditor !== false) {
            updateEditedPaints(part);
          }
        }

        markPartsTreeDirty();
      }

      function hasPaintEntries(paints) {
        if (!Array.isArray(paints)) { return false; }
        for (let i = 0; i < paints.length; i++) {
          const entry = paints[i];
          if (entry && typeof entry === 'object') {
            return true;
          }
        }
        return false;
      }

      function numbersClose(a, b, epsilon) {
        if (typeof a !== 'number' || typeof b !== 'number') { return a === b; }
        const difference = Math.abs(a - b);
        if (!isFinite(difference)) { return false; }
        return difference <= (epsilon !== undefined ? epsilon : 0.0005);
      }

      function viewPaintsEqual(paintA, paintB) {
        if (!paintA && !paintB) { return true; }
        if (!paintA || !paintB) { return false; }
        const viewA = createViewPaint(paintA);
        const viewB = createViewPaint(paintB);
        const colorA = viewA && viewA.color ? viewA.color : {};
        const colorB = viewB && viewB.color ? viewB.color : {};
        if (colorA.r !== colorB.r || colorA.g !== colorB.g || colorA.b !== colorB.b) { return false; }
        if (!numbersClose(viewA.alpha, viewB.alpha)) { return false; }
        if (!numbersClose(viewA.metallic, viewB.metallic)) { return false; }
        if (!numbersClose(viewA.roughness, viewB.roughness)) { return false; }
        if (!numbersClose(viewA.clearcoat, viewB.clearcoat)) { return false; }
        if (!numbersClose(viewA.clearcoatRoughness, viewB.clearcoatRoughness)) { return false; }
        return true;
      }

      function paintCollectionsEqual(paintsA, paintsB) {
        const lengthA = Array.isArray(paintsA) ? paintsA.length : 0;
        const lengthB = Array.isArray(paintsB) ? paintsB.length : 0;
        const maxLen = Math.max(lengthA, lengthB);
        if (maxLen === 0) { return true; }
        for (let i = 0; i < maxLen; i++) {
          const paintA = lengthA > i ? paintsA[i] : null;
          const paintB = lengthB > i ? paintsB[i] : null;
          if (!viewPaintsEqual(paintA, paintB)) {
            return false;
          }
        }
        return true;
      }

      function computePartHasCustomPaint(part) {
        if (!part || typeof part !== 'object') { return false; }
        if (hasPaintEntries(part.customPaints)) { return true; }
        const currentPaints = Array.isArray(part.currentPaints) ? part.currentPaints : [];
        if (!currentPaints.length) { return false; }
        const basePaints = Array.isArray(state.basePaints) ? state.basePaints : [];
        if (!basePaints.length) { return part.hasCustomPaint === true; }
        return !paintCollectionsEqual(currentPaints, basePaints);
      }

      function refreshCustomBadgeVisibility() {
        if (!Array.isArray(state.parts) || !state.parts.length) { return; }
        let changed = false;
        let mapChanged = false;
        for (let i = 0; i < state.parts.length; i++) {
          const part = state.parts[i];
          if (!part || typeof part !== 'object') { continue; }
          const computed = computePartHasCustomPaint(part);
          mapChanged = setCustomPaintState(part.partPath, computed) || mapChanged;
          if (part.hasCustomPaint !== computed) {
            const updatedPart = Object.assign({}, part, {
              hasCustomPaint: computed
            });
            applyPartReplacement(updatedPart, i);
            changed = true;
          }
        }
        if (changed || mapChanged) {
          computeFilteredParts();
        }
      }

      $scope.randomizeAllPartColors = function () {
        if (!state.vehicleId) { return; }
        if (state.randomizerProgress.active) { return; }
        if (!Array.isArray(state.parts) || !state.parts.length) { return; }

        const tasks = [];
        for (let i = 0; i < state.parts.length; i++) {
          const part = state.parts[i];
          if (!part || !part.partPath) { continue; }
          tasks.push({
            partPath: part.partPath,
            partName: part.partName || null,
            slotPath: part.slotPath || null,
            displayName: part.displayName || part.partName || part.partPath || 'Part'
          });
        }

        if (!tasks.length) { return; }

        beginRandomizerRun(tasks);
      };

      $scope.cancelRandomizeAllPartColors = function () {
        if (!state.randomizerProgress.active || !randomizerRun) { return; }
        if (state.randomizerProgress.cancelRequested) { return; }

        state.randomizerProgress.cancelRequested = true;

        finalizeRandomizer();
      };

      $scope.getRandomizerProgressWidth = function () {
        const progress = state.randomizerProgress;
        if (!progress || !progress.total) { return '0%'; }
        const ratio = Math.max(0, Math.min(1, progress.processedCount / progress.total));
        const percent = Math.round(ratio * 100);
        return percent + '%';
      };

      $scope.hasBasePaintChanges = function () {
        if (!$scope.basePaintEditors || !$scope.basePaintEditors.length) { return false; }
        const paints = getBasePaintEditorPaints();
        return !paintCollectionsEqual(state.basePaints, paints);
      };

      $scope.applyBasePaints = function () {
        if (!$scope.basePaintEditors || !$scope.basePaintEditors.length) { return; }
        const paints = getBasePaintEditorPaints();
        if (!paints.length) { return; }
        applyBasePaintsLocally(paints);
        const payload = { paints: paints };
        const command = 'freeroam_vehiclePartsPainting.setVehicleBasePaintsJson(' + toLuaString(JSON.stringify(payload)) + ')';
        sendExtensionCommand(command);
      };

      $scope.resetBasePaintEditors = function () {
        const source = Array.isArray(state.originalBasePaints) && state.originalBasePaints.length
          ? state.originalBasePaints
          : state.basePaints;
        $scope.basePaintEditors = convertPaintsToView(source);
        refreshActiveColorTarget();
      };

      $scope.hasCustomBadge = function (part) {
        if (!part || !part.partPath) { return false; }
        const path = part.partPath;
        if (Object.prototype.hasOwnProperty.call(customPaintStateByPath, path)) {
          return !!customPaintStateByPath[path];
        }
        return !!part.hasCustomPaint;
      };

      if (testHooks && typeof testHooks.registerController === 'function') {
        testHooks.registerController({
          getState: function () { return state; },
          getTreeNodesByPath: function () { return treeNodesByPath; },
          refreshCustomBadges: refreshCustomBadgeVisibility,
          computeFilteredParts: computeFilteredParts,
          markPartsTreeDirty: markPartsTreeDirty,
          getCustomPaintState: function () { return customPaintStateByPath; },
          getExtensionQueueSnapshot: function () { return extensionCommandQueue.slice(); },
          isExtensionReady: function () { return extensionReady; },
          isExtensionCommandProcessing: function () { return extensionCommandProcessing; },
          hasAvailabilityCheckInFlight: function () { return extensionAvailabilityCheckInFlight; },
          hasAvailabilityRetryScheduled: function () { return !!extensionAvailabilityRetryPromise; },
          getLastWorldReadyState: function () { return lastWorldReadyState; }
        });
      }

      function sendShowAllCommand() {
        sendExtensionCommand('freeroam_vehiclePartsPainting.showAllParts()');
      }

      function requestSavedConfigs(options) {
        let force = false;
        if (options && typeof options === 'object') {
          force = options.force === true;
        } else {
          force = options === true;
        }
        const command = 'freeroam_vehiclePartsPainting.requestSavedConfigs(' + (force ? 'true' : 'false') + ')';
        sendExtensionCommand(command);
      }

      function ensureSavedConfigsLoaded(options) {
        let force = false;
        if (options && typeof options === 'object') {
          force = options.force === true;
        } else {
          force = options === true;
        }
        if (!state.vehicleId) { return; }
        if (!force && savedConfigsLoadedForVehicleId === state.vehicleId) { return; }
        requestSavedConfigs(force);
      }

      registerWorldReadyListener('VehiclePartsPaintingWorldReady');
      registerWorldReadyListener('WorldReadyStateChanged', { forceOnReady: true });
      registerWorldReadyListener('WorldReadyState', { forceOnReady: true });

      function handleVehicleChange() {
        resetExtensionIntegrationState();
        resetUiForWorldChange();
        savedConfigsLoadedForVehicleId = null;
        requestExtensionLoad();
        $scope.refresh();
        bngApi.engineLua('settings.notifyUI()');
      }

      $scope.$on('VehicleChange', handleVehicleChange);

      function cancelSavedConfigRefreshTimer() {
        if (savedConfigRefreshTimeout) {
          $timeout.cancel(savedConfigRefreshTimeout);
          savedConfigRefreshTimeout = null;
        }
      }

      function scheduleSavedConfigRefresh(delay, options) {
        cancelSavedConfigRefreshTimer();
        if (typeof delay !== 'number' || !isFinite(delay) || delay < 0) { return; }
        const force = !!(options && (options === true || options.force === true));
        savedConfigRefreshTimeout = $timeout(function () {
          savedConfigRefreshTimeout = null;
          if (!state.vehicleId) { return; }
          requestSavedConfigs(force);
        }, delay);
      }

      function resetSavedConfigPreviewTracking() {
        savedConfigPreviewTracking = Object.create(null);
        savedConfigPendingPreviewByName = Object.create(null);
        savedConfigPreviewForceCounter = 0;
      }

      function normalizeSavedConfigNameKey(name) {
        if (typeof name !== 'string') { return null; }
        const trimmed = name.trim();
        if (!trimmed) { return null; }
        return trimmed.toLowerCase();
      }

      function queueSavedConfigPreviewByName(fileName) {
        const key = normalizeSavedConfigNameKey(fileName);
        if (!key) { return; }
        const existing = Object.prototype.hasOwnProperty.call(savedConfigPendingPreviewByName, key)
          ? savedConfigPendingPreviewByName[key]
          : null;
        const forceKey = existing && typeof existing.forceKey === 'string' && existing.forceKey
          ? existing.forceKey
          : ('force-name-' + (++savedConfigPreviewForceCounter) + '-' + Date.now());
        savedConfigPendingPreviewByName[key] = {
          attempts: SAVED_CONFIG_FAST_REFRESH_ATTEMPTS,
          forceKey: forceKey
        };
      }

      function markSavedConfigPreviewForRefresh(config) {
        if (!config || typeof config !== 'object') { return; }
        const key = (typeof config.relativePath === 'string' && config.relativePath)
          ? config.relativePath
          : null;
        if (!key) { return; }
        let signature = null;
        if (typeof config.previewSignature === 'string' && config.previewSignature) {
          signature = config.previewSignature;
        } else {
          signature = computeConfigPreviewSignature(config);
        }
        const forceKey = 'force-' + (++savedConfigPreviewForceCounter) + '-' + Date.now();
        savedConfigPreviewTracking[key] = {
          attempts: SAVED_CONFIG_FAST_REFRESH_ATTEMPTS,
          signature: signature,
          force: true,
          forceKey: forceKey
        };
      }

      function updateSavedConfigPreviewTracking(configs) {
        const previousTracking = savedConfigPreviewTracking || {};
        const previousPendingByName = savedConfigPendingPreviewByName || {};
        const next = Object.create(null);
        const nextPendingByName = Object.create(null);
        const consumedPendingByName = Object.create(null);
        let hasPending = false;
        if (Array.isArray(configs)) {
          configs.forEach(function (config) {
            if (!config || typeof config !== 'object') { return; }
            const key = (typeof config.relativePath === 'string' && config.relativePath)
              ? config.relativePath
              : null;
            if (!key) { return; }
            const previous = Object.prototype.hasOwnProperty.call(previousTracking, key)
              ? previousTracking[key]
              : null;
            const fileNameKey = normalizeSavedConfigNameKey(config.fileName);
            const pendingByName = (fileNameKey && Object.prototype.hasOwnProperty.call(previousPendingByName, fileNameKey))
              ? previousPendingByName[fileNameKey]
              : null;
            const signature = (typeof config.previewSignature === 'string' && config.previewSignature)
              ? config.previewSignature
              : computeConfigPreviewSignature(config);
            const hasPreviewImage = config.hasPreviewImage || hasConfigPreview(config);
            const isForced = !!((previous && previous.force) || pendingByName);
            const forceKey = (previous && typeof previous.forceKey === 'string')
              ? previous.forceKey
              : ((pendingByName && typeof pendingByName.forceKey === 'string') ? pendingByName.forceKey : null);

            if (!isForced) {
              return;
            }

            if (pendingByName && fileNameKey) {
              consumedPendingByName[fileNameKey] = true;
            }

            if (hasPreviewImage) {
              return;
            }

            if (isForced && previous && previous.signature && previous.signature !== signature) {
              return;
            }

            let attempts = SAVED_CONFIG_FAST_REFRESH_ATTEMPTS;
            if (!isForced && previous && previous.signature && previous.signature !== signature) {
              attempts = SAVED_CONFIG_FAST_REFRESH_ATTEMPTS;
            } else if (previous && typeof previous.attempts === 'number') {
              attempts = previous.attempts;
            } else if (pendingByName && typeof pendingByName.attempts === 'number') {
              attempts = pendingByName.attempts;
            }

            if (attempts <= 0) {
              next[key] = { attempts: 0, signature: signature, force: isForced, forceKey: isForced ? forceKey : null };
              return;
            }

            const remaining = attempts - 1;
            if (remaining > 0) {
              hasPending = true;
              next[key] = { attempts: remaining, signature: signature, force: isForced, forceKey: isForced ? forceKey : null };
            } else {
              next[key] = { attempts: 0, signature: signature, force: isForced, forceKey: isForced ? forceKey : null };
            }
          });
        }
        for (const pendingKey in previousPendingByName) {
          if (!Object.prototype.hasOwnProperty.call(previousPendingByName, pendingKey)) { continue; }
          if (Object.prototype.hasOwnProperty.call(consumedPendingByName, pendingKey)) { continue; }
          const pending = previousPendingByName[pendingKey];
          if (!pending || typeof pending !== 'object') { continue; }
          const attempts = (typeof pending.attempts === 'number')
            ? pending.attempts
            : SAVED_CONFIG_FAST_REFRESH_ATTEMPTS;
          if (attempts > 1) {
            hasPending = true;
            nextPendingByName[pendingKey] = {
              attempts: attempts - 1,
              forceKey: pending.forceKey
            };
          }
        }
        savedConfigPreviewTracking = next;
        savedConfigPendingPreviewByName = nextPendingByName;
        return hasPending;
      }

      function highlightPart(partPath) {
        if (!partPath) { return; }
        const command = 'freeroam_vehiclePartsPainting.highlightPart(' + toLuaString(partPath) + ')';
        sendExtensionCommand(command);
      }

      function beginPartHover(part) {
        if (!part || !part.partPath) { return; }
        const path = part.partPath;
        if (state.hoveredPartPath === path) { return; }
        state.hoveredPartPath = path;
        highlightPart(path);
      }

      function endPartHover(part) {
        if (!state.hoveredPartPath) {
          return;
        }
        if (part && part.partPath && state.hoveredPartPath !== part.partPath) {
          return;
        }
        state.hoveredPartPath = null;
        sendShowAllCommand();
      }

      function updateEditedPaints(part) {
        if (!part) {
          $scope.editedPaints = [];
          if (colorPickerState.context === 'part') {
            clearActiveColorTarget();
          }
          return;
        }
        const candidates = [
          part.currentPaints,
          part.customPaints,
          part.paints
        ];
        let source = null;
        for (let i = 0; i < candidates.length; i++) {
          const candidate = candidates[i];
          if (Array.isArray(candidate) && candidate.length) {
            source = candidate;
            break;
          }
        }
        if (!source || !source.length) {
          source = state.basePaints;
        }
        $scope.editedPaints = convertPaintsToView(source);
        refreshActiveColorTarget();
      }

      function setSelectedPart(part, options) {
        options = options || {};
        const previousPath = state.selectedPartPath;
        const newPath = part ? part.partPath : null;

        state.selectedPartPath = newPath;
        state.selectedPart = part || null;
        state.partPaintCollapsed = false;

        if (!part) {
          state.hasUserSelectedPart = false;
        } else if (options.userSelected) {
          state.hasUserSelectedPart = true;
        }

        updateEditedPaints(part);

        if (newPath !== previousPath && !state.hoveredPartPath) {
          sendShowAllCommand();
        }
      }

      function findPartByPath(partPath) {
        const entry = getPartEntry(partPath);
        return entry.part;
      }

      function updateLocalPartPaintState(partPath, paints, hasCustomPaint) {
        if (!partPath) { return false; }
        const entry = getPartEntry(partPath);
        const originalPart = entry.part;
        let index = entry.index;
        if (!originalPart) { return false; }

        const updatedPart = Object.assign({}, originalPart);

        if (hasCustomPaint) {
          const clonedPaints = clonePaints(paints);
          if (!clonedPaints.length) { return false; }
          updatedPart.hasCustomPaint = true;
          updatedPart.customPaints = clonedPaints;
          updatedPart.currentPaints = clonePaints(clonedPaints);
        } else {
          updatedPart.hasCustomPaint = false;
          updatedPart.customPaints = null;
          const baseClone = clonePaints(state.basePaints);
          updatedPart.currentPaints = baseClone.length ? baseClone : [];
        }

        if (index === -1) {
          index = findPartIndex(partPath);
        }

        applyPartReplacement(updatedPart, index);

        return true;
      }

      function matchesFilter(part, filter) {
        if (!filter) { return true; }
        if (!part) { return false; }
        const lowered = filter.toLowerCase();
        const fields = [];
        if (part.displayName) { fields.push(part.displayName); }
        if (part.partName) { fields.push(part.partName); }
        if (part.slotName) { fields.push(part.slotName); }
        if (part.slotLabel) { fields.push(part.slotLabel); }
        if (part.partPath) { fields.push(part.partPath); }
        if (part.slotPath) { fields.push(part.slotPath); }
        for (let i = 0; i < fields.length; i++) {
          const value = fields[i];
          if (typeof value === 'string' && value.toLowerCase().indexOf(lowered) !== -1) {
            return true;
          }
        }
        return false;
      }

      function buildHighlightSegments(value, loweredFilter, filterLength) {
        const text = (value === undefined || value === null) ? '' : String(value);
        if (!text) { return []; }
        if (!loweredFilter || !filterLength) {
          return [{ text: text, match: false }];
        }
        const loweredText = text.toLowerCase();
        const segments = [];
        let searchIndex = 0;
        let matchIndex = loweredText.indexOf(loweredFilter, searchIndex);
        while (matchIndex !== -1) {
          if (matchIndex > searchIndex) {
            segments.push({ text: text.substring(searchIndex, matchIndex), match: false });
          }
          const endIndex = matchIndex + filterLength;
          segments.push({ text: text.substring(matchIndex, endIndex), match: true });
          searchIndex = endIndex;
          matchIndex = loweredText.indexOf(loweredFilter, searchIndex);
        }
        if (searchIndex < text.length) {
          segments.push({ text: text.substring(searchIndex), match: false });
        }
        if (!segments.length) {
          segments.push({ text: text, match: false });
        }
        return segments;
      }

      function isWhitespaceChar(ch) {
        if (ch === undefined || ch === null) { return true; }
        return String(ch).trim() === '';
      }

      function mergeSegmentIntoWord(currentWord, match, piece) {
        if (!piece) { return currentWord; }
        if (!currentWord) {
          currentWord = { segments: [] };
        }
        const segments = currentWord.segments;
        const lastSegment = segments.length ? segments[segments.length - 1] : null;
        if (lastSegment && lastSegment.match === match) {
          lastSegment.text += piece;
        } else {
          segments.push({ text: piece, match: match });
        }
        return currentWord;
      }

      function groupSegmentsIntoWords(segments) {
        if (!segments || !segments.length) { return []; }
        const words = [];
        let currentWord = null;

        for (let i = 0; i < segments.length; i++) {
          const segment = segments[i];
          if (!segment || segment.text === undefined || segment.text === null) { continue; }
          const text = String(segment.text);
          if (!text) { continue; }

          let lastIndex = 0;
          for (let j = 0; j < text.length; j++) {
            if (isWhitespaceChar(text.charAt(j))) {
              if (lastIndex < j) {
                currentWord = mergeSegmentIntoWord(currentWord, segment.match, text.substring(lastIndex, j));
              }
              if (currentWord && currentWord.segments.length) {
                words.push(currentWord);
                currentWord = null;
              }
              lastIndex = j + 1;
            }
          }

          if (lastIndex < text.length) {
            currentWord = mergeSegmentIntoWord(currentWord, segment.match, text.substring(lastIndex));
          }
        }

        if (currentWord && currentWord.segments.length) {
          words.push(currentWord);
        }

        return words;
      }

      function createFilterResult(part, loweredFilter) {
        const filterLength = loweredFilter ? loweredFilter.length : 0;
        const displayName = part && (part.displayName || part.partName || part.partPath || '');
        const slotLabel = part && (part.slotLabel || part.slotName || '');
        const identifier = part && (part.partPath || part.partName || '');
        const nameSegments = buildHighlightSegments(displayName, loweredFilter, filterLength);
        const slotSegments = buildHighlightSegments(slotLabel, loweredFilter, filterLength);
        const identifierSegments = buildHighlightSegments(identifier, loweredFilter, filterLength);
        return {
          part: part,
          nameSegments: nameSegments,
          nameWordSegments: groupSegmentsIntoWords(nameSegments),
          slotSegments: slotSegments,
          slotWordSegments: groupSegmentsIntoWords(slotSegments),
          identifierSegments: identifierSegments
        };
      }

      function normalizeSlotPath(slotPath) {
        if (slotPath === undefined || slotPath === null) { return ''; }
        let normalized = String(slotPath);
        normalized = normalized.replace(/\\/g, '/');
        normalized = normalized.trim();
        if (!normalized) { return ''; }
        normalized = normalized.replace(/\/+/g, '/');
        normalized = normalized.replace(/^\/+/g, '');
        normalized = normalized.replace(/\/+$/g, '');
        return normalized;
      }

      function getParentSlotKey(normalizedSlotPath) {
        if (!normalizedSlotPath) { return null; }
        const index = normalizedSlotPath.lastIndexOf('/');
        if (index === -1) { return ''; }
        return normalizedSlotPath.substring(0, index);
      }

      function compareTreeNodes(a, b) {
        const orderA = typeof a._order === 'number' ? a._order : Number.POSITIVE_INFINITY;
        const orderB = typeof b._order === 'number' ? b._order : Number.POSITIVE_INFINITY;
        if (orderA !== orderB) { return orderA - orderB; }

        const slotA = a.part && a.part.slotName ? String(a.part.slotName).toLowerCase() : '';
        const slotB = b.part && b.part.slotName ? String(b.part.slotName).toLowerCase() : '';
        if (slotA && slotB && slotA !== slotB) { return slotA < slotB ? -1 : 1; }

        const nameA = a.part && a.part.displayName ? String(a.part.displayName).toLowerCase() : '';
        const nameB = b.part && b.part.displayName ? String(b.part.displayName).toLowerCase() : '';
        if (nameA !== nameB) { return nameA < nameB ? -1 : 1; }

        const pathA = a.part && a.part.partPath ? String(a.part.partPath) : '';
        const pathB = b.part && b.part.partPath ? String(b.part.partPath) : '';
        return pathA < pathB ? -1 : (pathA > pathB ? 1 : 0);
      }

      function buildPartsTree(parts) {
        if (!Array.isArray(parts)) { return []; }

        const nodesBySlotPath = Object.create(null);
        const roots = [];

        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];
          if (!part || typeof part !== 'object') { continue; }
          const normalizedSlotPath = normalizeSlotPath(part.slotPath);
          const node = {
            part: part,
            children: [],
            _normalizedSlotPath: normalizedSlotPath,
            _order: i
          };

          nodesBySlotPath[normalizedSlotPath] = node;
        }

        const slotKeys = Object.keys(nodesBySlotPath);
        for (let i = 0; i < slotKeys.length; i++) {
          const slotKey = slotKeys[i];
          const node = nodesBySlotPath[slotKey];
          const parentKey = getParentSlotKey(node._normalizedSlotPath);
          if (parentKey === null) {
            roots.push(node);
            continue;
          }
          const parent = nodesBySlotPath[parentKey];
          if (parent) {
            parent.children.push(node);
          } else {
            roots.push(node);
          }
        }

        function sortNodes(list) {
          list.sort(compareTreeNodes);
          for (let i = 0; i < list.length; i++) {
            const childNode = list[i];
            if (childNode.children && childNode.children.length) {
              sortNodes(childNode.children);
            }
          }
        }

        sortNodes(roots);

        function cleanupMetadata(list) {
          for (let i = 0; i < list.length; i++) {
            const entry = list[i];
            delete entry._normalizedSlotPath;
            delete entry._order;
            if (entry.children && entry.children.length) {
              cleanupMetadata(entry.children);
            }
          }
        }

        cleanupMetadata(roots);

        return roots;
      }

      function setExpansionForNodes(nodes, expanded) {
        if (!Array.isArray(nodes)) { return; }
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          if (!node || !node.part || !node.part.partPath) { continue; }
          state.expandedNodes[node.part.partPath] = !!expanded;
          if (node.children && node.children.length) {
            setExpansionForNodes(node.children, expanded);
          }
        }
      }

      function computeFilteredParts() {
        ensurePartsTreeCurrent();
        const rawFilter = typeof state.filterText === 'string' ? state.filterText : '';
        const trimmedFilter = rawFilter.trim();
        const normalized = trimmedFilter.toLowerCase();
        const parts = Array.isArray(state.parts) ? state.parts.slice() : [];
        let filtered = parts;
        if (normalized) {
          filtered = parts.filter(function (part) {
            return matchesFilter(part, normalized);
          });
        }
        state.filteredParts = filtered;
        state.filteringActive = !!normalized;
        if (state.filteringActive) {
          state.filterResults = filtered.map(function (part) {
            return createFilterResult(part, normalized);
          });
        } else {
          state.filterResults = [];
        }
        state.filteredTree = state.partsTree;

        const hoveredPath = state.hoveredPartPath;
        if (hoveredPath && !filtered.some(function (part) { return part.partPath === hoveredPath; })) {
          state.hoveredPartPath = null;
          sendShowAllCommand();
        }

        const previousPath = state.selectedPartPath;
        const hadHover = !!hoveredPath;

        if (!filtered.length) {
          state.hoveredPartPath = null;
          setSelectedPart(null);
          if (hadHover && !previousPath) {
            sendShowAllCommand();
          }
          return;
        }

        let target = filtered.find(function (part) { return part.partPath === previousPath; });

        if (!target) {
          if (state.hasUserSelectedPart) {
            target = filtered[0];
          } else {
            const hoverBeforeClear = !!state.hoveredPartPath;
            state.hoveredPartPath = null;
            setSelectedPart(null);
            if (hoverBeforeClear && !previousPath) {
              sendShowAllCommand();
            }
            return;
          }
        }

        if (target) {
          setSelectedPart(target);
        }
      }

      $scope.$watch(function () { return state.filterText; }, function () {
        computeFilteredParts();
      });

      $scope.onColorChannelChanged = function (paint) {
        sanitizeColor(paint);
        syncHtmlColor(paint);
        if (colorPickerState.working === paint) {
          syncActiveHsvFromWorking();
        }
      };

      $scope.onFinishValueChanged = function (paint, key) {
        sanitizeFinishProperty(paint, key);
      };

      $scope.onHtmlColorInputChanged = function (paint) {
        if (!paint) { return; }
        const parsed = parseHtmlColor(paint.htmlColor);
        if (!parsed) { return; }
        const color = ensureColorObject(paint);
        color.r = parsed.r;
        color.g = parsed.g;
        color.b = parsed.b;
        syncHtmlColor(paint);
        if (colorPickerState.working === paint) {
          syncActiveHsvFromWorking();
        }
      };

      $scope.onHtmlColorInputBlur = function (paint) {
        if (!paint) { return; }
        const parsed = parseHtmlColor(paint.htmlColor);
        if (!parsed) {
          syncHtmlColor(paint);
          if (colorPickerState.working === paint) {
            syncActiveHsvFromWorking();
          }
        }
      };

      $scope.getColorPreviewStyle = function (paint) {
        return { background: getPaintCssColor(paint) };
      };

      $scope.getColorHex = function (paint) {
        return getPaintHex(paint);
      };

      $scope.getColorPresets = function () {
        return Array.isArray(state.colorPresets) ? state.colorPresets : [];
      };

      $scope.getColorPresetStyle = function (preset) {
        return getPresetStyle(preset);
      };

      $scope.getColorPresetTitle = function (preset) {
        return getPresetTitle(preset);
      };

      $scope.applyColorPreset = function (paint, preset) {
        applyPresetToPaint(paint, preset);
      };

      $scope.addColorPreset = function (paint) {
        if (!paint) { return; }
        const color = ensureColorObject(paint);
        const baseColor = [
          clamp01(color.r / 255),
          clamp01(color.g / 255),
          clamp01(color.b / 255),
          clamp01(typeof paint.alpha === 'number' ? paint.alpha : 1)
        ];
        const payload = {
          value: baseColor.slice(),
          paint: {
            baseColor: baseColor.slice(),
            metallic: clamp01(typeof paint.metallic === 'number' ? paint.metallic : 0),
            roughness: clamp01(typeof paint.roughness === 'number' ? paint.roughness : 0),
            clearcoat: clamp01(typeof paint.clearcoat === 'number' ? paint.clearcoat : 0),
            clearcoatRoughness: clamp01(typeof paint.clearcoatRoughness === 'number' ? paint.clearcoatRoughness : 0)
          }
        };
        const defaultName = rgbToHex(payload.value[0], payload.value[1], payload.value[2]);
        let chosenName = defaultName;
        if (typeof window !== 'undefined' && typeof window.prompt === 'function') {
          const response = window.prompt('Name for color preset', defaultName);
          if (typeof response === 'string') {
            const trimmed = response.trim();
            if (trimmed) {
              chosenName = trimmed;
            }
          }
        }
        payload.name = chosenName;
        const sanitizedExisting = cloneSanitizedPresets(state.colorPresets);
        const sanitizedNew = sanitizePresetEntry(payload);
        if (!sanitizedNew) { return; }
        const targetName = sanitizedNew.name ? sanitizedNew.name.toLowerCase() : null;
        let replaced = false;
        if (targetName) {
          for (let i = 0; i < sanitizedExisting.length; i++) {
            const existingName = sanitizedExisting[i].name;
            if (existingName && existingName.toLowerCase() === targetName) {
              sanitizedExisting[i] = sanitizedNew;
              replaced = true;
              break;
            }
          }
        }
        if (!replaced) {
          sanitizedExisting.push(sanitizedNew);
        }
        applyUserPaintPresets(sanitizedExisting);
        updateColorPresets(sanitizedExisting);
        closeRemovePresetDialog();
      };

      $scope.onPresetClick = function ($event, paint, preset) {
        if (presetHoldTriggered) {
          presetHoldTriggered = false;
          if ($event && typeof $event.preventDefault === 'function') { $event.preventDefault(); }
          if ($event && typeof $event.stopPropagation === 'function') { $event.stopPropagation(); }
          return;
        }
        $scope.applyColorPreset(paint, preset);
      };

      $scope.onPresetPressStart = function ($event, preset) {
        if (!preset || preset.storageIndex === null || preset.storageIndex === undefined) {
          cancelPresetHoldTimer();
          presetHoldTriggered = false;
          return;
        }
        cancelPresetHoldTimer();
        presetHoldTriggered = false;
        presetHoldTimeout = $timeout(function () {
          presetHoldTimeout = null;
          presetHoldTriggered = true;
          openRemovePresetDialog(preset);
        }, PRESET_HOLD_DURATION_MS);
      };

      $scope.onPresetPressEnd = function () {
        if (presetHoldTimeout) {
          $timeout.cancel(presetHoldTimeout);
          presetHoldTimeout = null;
          presetHoldTriggered = false;
        }
      };

      $scope.onPresetPressCancel = function () {
        if (presetHoldTimeout) {
          $timeout.cancel(presetHoldTimeout);
          presetHoldTimeout = null;
        }
        presetHoldTriggered = false;
      };

      $scope.confirmRemovePreset = function () {
        const dialog = state.removePresetDialog;
        if (!dialog || !dialog.preset) {
          closeRemovePresetDialog();
          return;
        }
        const index = dialog.preset.storageIndex;
        const parsedIndex = parseInt(index, 10);
        if (!isFinite(parsedIndex) || parsedIndex < 1) {
          closeRemovePresetDialog();
          return;
        }
        const currentPresets = Array.isArray(state.colorPresets) ? state.colorPresets : [];
        const targetIndex = currentPresets.findIndex(function (entry) { return entry && entry.storageIndex === parsedIndex; });
        if (targetIndex === -1) {
          closeRemovePresetDialog();
          return;
        }
        const sanitizedExisting = cloneSanitizedPresets(currentPresets);
        if (targetIndex < 0 || targetIndex >= sanitizedExisting.length) {
          closeRemovePresetDialog();
          return;
        }
        sanitizedExisting.splice(targetIndex, 1);
        applyUserPaintPresets(sanitizedExisting);
        updateColorPresets(sanitizedExisting);
        closeRemovePresetDialog();
      };

      $scope.cancelRemovePreset = function () {
        closeRemovePresetDialog();
      };

      $scope.isPaletteCollapsed = function (context, index) {
        const container = getPaletteCollapseContainer(context);
        if (!container) { return false; }
        const key = index != null ? index : 0;
        return !!container[key];
      };

      $scope.togglePaletteCollapse = function (context, index) {
        const container = getPaletteCollapseContainer(context);
        if (!container) { return; }
        const key = index != null ? index : 0;
        container[key] = !container[key];
      };

      $scope.copyFromVehicle = function (index) {
        if (!state.basePaints.length) { return; }
        const paint = state.basePaints[index] || state.basePaints[state.basePaints.length - 1];
        if (!paint) { return; }
        $scope.editedPaints[index] = createViewPaint(paint);
        handlePaintReplacement('part', index);
      };

      $scope.activateColorEditor = function (context, index) {
        setActiveColorTarget(context, index);
      };

      $scope.isColorEditorActive = function (context, index) {
        return colorPickerState.visible &&
          colorPickerState.context === context &&
          colorPickerState.index === index &&
          !!colorPickerState.working;
      };

      $scope.getColorButtonLabel = function (context, index) {
        const slot = index != null ? (index + 1) : '';
        if (context === 'base') {
          return 'Edit vehicle paint ' + slot + ' color';
        }
        if (context === 'part') {
          const part = state.selectedPart;
          const partLabel = part ? (part.displayName || part.partName || 'Part') : 'Part';
          return 'Edit ' + partLabel + ' paint ' + slot + ' color';
        }
        return 'Edit color';
      };

      function getActiveColorLabel() {
        if (!colorPickerState.working) { return ''; }
        if (colorPickerState.context === 'base') {
          return 'Vehicle paint ' + (colorPickerState.index + 1);
        }
        if (colorPickerState.context === 'part') {
          const part = state.selectedPart;
          const partLabel = part ? (part.displayName || part.partName || 'Part') : 'Part';
          return partLabel + ' – Paint ' + (colorPickerState.index + 1);
        }
        return '';
      }

      $scope.getActiveColorTargetLabel = function () {
        return getActiveColorLabel();
      };

      $scope.getHsvRectangleStyle = function () {
        const hue = colorPickerState.hsv.h || 0;
        return {
          background: 'linear-gradient(to right, #fff, hsl(' + Math.round(hue) + ', 100%, 50%))'
        };
      };

      $scope.getHsvPointerStyle = function () {
        const saturation = clamp01(colorPickerState.hsv.s || 0);
        const value = clamp01(colorPickerState.hsv.v || 0);
        return {
          left: (saturation * 100) + '%',
          top: ((1 - value) * 100) + '%'
        };
      };

      $scope.onHueSliderChange = function () {
        if (!colorPickerState.working) { return; }
        applyActiveHsv();
      };

      $scope.onHsvRectangleMouseDown = function ($event) {
        if (!colorPickerState.working) { return; }
        if ($event && typeof $event.preventDefault === 'function') { $event.preventDefault(); }
        const target = $event && $event.currentTarget ? $event.currentTarget : null;
        if (!target || typeof target.getBoundingClientRect !== 'function') { return; }
        colorPickerState.rectBounds = target.getBoundingClientRect();
        hsvRectDragging = true;
        updateHsvFromClientPosition($event.clientX, $event.clientY);
        if (globalWindow) {
          globalWindow.addEventListener('mousemove', handleHsvRectMouseMove);
          globalWindow.addEventListener('mouseup', handleHsvRectMouseUp);
        }
      };

      $scope.applyColorPickerSelection = function () {
        if (!colorPickerState.working || !colorPickerState.targetPaint) { return; }
        applyWorkingPaintToTarget();
        clearActiveColorTarget();
      };

      $scope.cancelColorPicker = function () {
        clearActiveColorTarget();
      };

      $scope.selectPart = function (part) {
        if (!part) { return; }
        setSelectedPart(part, { userSelected: true });
      };

      $scope.onPartMouseEnter = function (part) {
        beginPartHover(part);
      };

      $scope.onPartMouseLeave = function (part) {
        endPartHover(part);
      };

      $scope.toggleNode = function (part, $event) {
        if ($event && typeof $event.stopPropagation === 'function') {
          $event.stopPropagation();
        }
        if (!part || !part.partPath) { return; }
        const path = part.partPath;
        const current = state.expandedNodes[path];
        if (current === undefined) {
          state.expandedNodes[path] = true;
        } else {
          state.expandedNodes[path] = !current;
        }
      };

      $scope.isNodeExpanded = function (part) {
        if (!part || !part.partPath) { return true; }
        const value = state.expandedNodes[part.partPath];
        if (value === undefined) { return false; }
        return !!value;
      };

      $scope.expandAllNodes = function () {
        ensurePartsTreeCurrent();
        setExpansionForNodes(state.partsTree, true);
      };

      $scope.collapseAllNodes = function () {
        ensurePartsTreeCurrent();
        setExpansionForNodes(state.partsTree, false);
      };

      $scope.areTreeControlsDisabled = function () {
        return !!state.filteringActive;
      };

      $scope.clearFilter = function () {
        state.filterText = '';
      };

      $scope.minimizeApp = function () {
        const presentation = computeMinimizedPresentation();
        state.minimizedAlignment = presentation.alignment;
        state.minimizedInlineStyle = presentation.style;
        state.minimized = true;
        persistMinimizedState(true, state.minimizedAlignment, presentation.offset);

        if (state.motionWarning.dialogVisible && !state.motionWarning.acknowledged) {
          state.motionWarning.dialogVisible = false;
          state.motionWarning.pending = true;
        }
      };

      $scope.restoreApp = function () {
        state.minimized = false;
        state.minimizedAlignment = 'left';
        state.minimizedInlineStyle = {};
        persistMinimizedState(false);

        if (state.motionWarning.pending && state.motionWarning.moving && !state.motionWarning.acknowledged) {
          state.motionWarning.dialogVisible = true;
        }

        state.motionWarning.pending = false;
      };

      $scope.dismissMotionWarning = function () {
        state.motionWarning.dialogVisible = false;
        state.motionWarning.acknowledged = true;
        state.motionWarning.pending = false;
      };

      $scope.confirmLiveryEditorLaunch = function () {
        const callback = pendingLiveryEditorLaunch;
        clearLiveryEditorConfirmation();
        if (typeof callback === 'function') {
          try {
            callback();
          } catch (err) {
            if (globalWindow && globalWindow.console && typeof globalWindow.console.error === 'function') {
              globalWindow.console.error('VehiclePartsPainting: Livery editor launch callback failed.', err);
            }
          }
        }
      };

      $scope.cancelLiveryEditorLaunch = function () {
        clearLiveryEditorConfirmation();
      };

      $scope.openLiveryEditor = function () {
        clearLiveryEditorConfirmation();
        if (!state.vehicleId) {
          sendUiMessage(LIVERY_EDITOR_NO_VEHICLE_MESSAGE);
          return;
        }

        if (state.liveryEditorSupported === false) {
          sendUiMessage(LIVERY_EDITOR_UNSUPPORTED_MESSAGE);
          return;
        }

        const bngVue = globalWindow && globalWindow.bngVue;
        const gotoGameState = bngVue && bngVue.gotoGameState;

        if (typeof gotoGameState !== 'function') {
          if (globalWindow && globalWindow.console && typeof globalWindow.console.warn === 'function') {
            globalWindow.console.warn('VehiclePartsPainting: gotoGameState is unavailable; cannot open livery editor.');
          }
          sendUiMessage(LIVERY_EDITOR_UNAVAILABLE_MESSAGE);
          return;
        }

        const vehicleIdAtRequest = state.vehicleId;
        requestDynamicDecalSupport(function (supported) {
          if (vehicleIdAtRequest !== state.vehicleId) { return; }
          $scope.$evalAsync(function () {
            const isSupported = !!supported;
            setLiveryEditorSupported(isSupported);
            if (!isSupported) {
              sendUiMessage(LIVERY_EDITOR_UNSUPPORTED_MESSAGE);
              return;
            }

            showLiveryEditorConfirmation(function () {
              try {
                gotoGameState.call(bngVue, 'livery-manager');
              } catch (err) {
                if (globalWindow && globalWindow.console && typeof globalWindow.console.error === 'function') {
                  globalWindow.console.error('VehiclePartsPainting: Failed to open livery editor.', err);
                }
              }
            });
          });
        });
      };

      function isCollapseToggleEvent($event) {
        if (!$event || !$event.target) { return false; }
        const target = $event.target;
        if (target && target.classList && target.classList.contains('collapse-toggle')) { return true; }
        if (target && typeof target.closest === 'function') {
          const toggleButton = target.closest('.collapse-toggle');
          if (toggleButton) { return true; }
        }
        return false;
      }

      $scope.toggleBasePaintCollapsed = function () {
        state.basePaintCollapsed = !state.basePaintCollapsed;
      };

      $scope.togglePartPaintCollapsed = function () {
        state.partPaintCollapsed = !state.partPaintCollapsed;
      };

      $scope.toggleRandomizerCollapsed = function () {
        state.randomizerCollapsed = !state.randomizerCollapsed;
      };

      $scope.toggleConfigToolsCollapsed = function () {
        state.configToolsCollapsed = !state.configToolsCollapsed;
        if (!state.configToolsCollapsed) {
          ensureSavedConfigsLoaded();
        }
      };

      $scope.onConfigToolsContainerClick = function ($event) {
        if (isCollapseToggleEvent($event)) { return; }
        if (!state.configToolsCollapsed) { return; }
        if ($event && typeof $event.stopPropagation === 'function') {
          $event.stopPropagation();
        }
        state.configToolsCollapsed = false;
        ensureSavedConfigsLoaded();
      };

      $scope.onConfigToolsHeaderClick = function ($event) {
        if (isCollapseToggleEvent($event)) { return; }
        if ($event && typeof $event.stopPropagation === 'function') {
          $event.stopPropagation();
        }
        state.configToolsCollapsed = !state.configToolsCollapsed;
        if (!state.configToolsCollapsed) {
          ensureSavedConfigsLoaded();
        }
      };

      $scope.onBasePaintPanelClick = function ($event) {
        if (isCollapseToggleEvent($event)) { return; }
        if (!state.basePaintCollapsed) { return; }
        if ($event && typeof $event.stopPropagation === 'function') {
          $event.stopPropagation();
        }
        state.basePaintCollapsed = false;
      };

      $scope.onBasePaintHeaderClick = function ($event) {
        if (isCollapseToggleEvent($event)) { return; }
        if ($event && typeof $event.stopPropagation === 'function') {
          $event.stopPropagation();
        }
        state.basePaintCollapsed = !state.basePaintCollapsed;
      };

      $scope.onRandomizerPanelClick = function ($event) {
        if (isCollapseToggleEvent($event)) { return; }
        if (!state.randomizerCollapsed) { return; }
        if ($event && typeof $event.stopPropagation === 'function') {
          $event.stopPropagation();
        }
        state.randomizerCollapsed = false;
      };

      $scope.onRandomizerHeaderClick = function ($event) {
        if (isCollapseToggleEvent($event)) { return; }
        if ($event && typeof $event.stopPropagation === 'function') {
          $event.stopPropagation();
        }
        state.randomizerCollapsed = !state.randomizerCollapsed;
      };

      $scope.onPartPaintPanelClick = function ($event) {
        if (isCollapseToggleEvent($event)) { return; }
        if (!state.partPaintCollapsed) { return; }
        if ($event && typeof $event.stopPropagation === 'function') {
          $event.stopPropagation();
        }
        state.partPaintCollapsed = false;
      };

      $scope.onPartPaintHeaderClick = function ($event) {
        if (isCollapseToggleEvent($event)) { return; }
        if ($event && typeof $event.stopPropagation === 'function') {
          $event.stopPropagation();
        }
        state.partPaintCollapsed = !state.partPaintCollapsed;
      };

      $scope.refresh = function () {
        sendExtensionCommand('freeroam_vehiclePartsPainting.requestState()');
      };

      $scope.refreshSavedConfigs = function () {
        ensureSavedConfigsLoaded(true);
      };

      function getSavedConfigDisplayName(config) {
        if (!config || typeof config !== 'object') { return ''; }
        if (config.displayName && typeof config.displayName === 'string' && config.displayName.trim()) {
          return config.displayName.trim();
        }
        if (config.fileName && typeof config.fileName === 'string' && config.fileName.trim()) {
          return config.fileName.trim();
        }
        if (config.relativePath && typeof config.relativePath === 'string' && config.relativePath.trim()) {
          const relative = config.relativePath.trim();
          const parts = relative.split('/');
          const last = parts[parts.length - 1] || '';
          if (last.toLowerCase().endsWith('.pc')) {
            return last.substring(0, last.length - 3) || last;
          }
          return last || relative;
        }
        return 'Configuration';
      }

      function computeConfigPreviewSignature(config) {
        if (!config || typeof config !== 'object') { return ''; }
        const previewImage = typeof config.previewImage === 'string' ? config.previewImage : '';
        const fileName = typeof config.fileName === 'string' ? config.fileName : '';
        const relativePath = typeof config.relativePath === 'string' ? config.relativePath : '';
        const markers = [];
        if (typeof config.fileDate === 'number') { markers.push(config.fileDate); }
        if (typeof config.fileSize === 'number') { markers.push(config.fileSize); }
        if (typeof config.modified === 'number') { markers.push(config.modified); }
        if (typeof config.timestamp === 'number') { markers.push(config.timestamp); }
        if (typeof config.timeStamp === 'number') { markers.push(config.timeStamp); }
        if (typeof config.mtime === 'number') { markers.push(config.mtime); }
        if (typeof config.updateTime === 'number') { markers.push(config.updateTime); }
        if (typeof config.version === 'number') { markers.push(config.version); }
        return [relativePath, fileName, previewImage, markers.join('|')].join('::');
      }

      function mergeSavedConfigEntry(target, source) {
        if (!source || typeof source !== 'object') { return null; }
        const computedKeys = { displayName: true, hasPreviewImage: true, previewPath: true, previewSrc: true, previewSignature: true };
        const result = target && typeof target === 'object' ? target : {};
        const previousSignature = (result && typeof result.previewSignature === 'string' && result.previewSignature)
          ? result.previewSignature
          : null;
        const hadPreviewQuery = !!(result && typeof result.previewSrc === 'string' && result.previewSrc.indexOf('?') !== -1);
        Object.keys(result).forEach(function (key) {
          if (Object.prototype.hasOwnProperty.call(computedKeys, key)) { return; }
          if (!Object.prototype.hasOwnProperty.call(source, key)) {
            delete result[key];
          }
        });
        for (const key in source) {
          if (Object.prototype.hasOwnProperty.call(source, key)) {
            result[key] = source[key];
          }
        }
        result.displayName = getSavedConfigDisplayName(result);
        result.hasPreviewImage = hasConfigPreview(result);
        const previewPath = resolveConfigPreviewPath(result);
        const previewSignature = computeConfigPreviewSignature(result);
        const pathKey = (typeof result.relativePath === 'string' && result.relativePath)
          ? result.relativePath
          : null;
        const tracking = (pathKey && Object.prototype.hasOwnProperty.call(savedConfigPreviewTracking, pathKey))
          ? savedConfigPreviewTracking[pathKey]
          : null;
        const forcedRefreshActive = !!(tracking && tracking.force);
        const forcedAttempts = (forcedRefreshActive && typeof tracking.attempts === 'number')
          ? tracking.attempts
          : null;
        let forcedBaseKey = null;
        if (forcedRefreshActive) {
          if (tracking && typeof tracking.forceKey === 'string' && tracking.forceKey) {
            forcedBaseKey = tracking.forceKey;
          } else if (tracking && tracking.signature) {
            forcedBaseKey = tracking.signature;
          } else {
            forcedBaseKey = previewSignature || previousSignature || 'refresh';
          }
        }
        result.previewPath = previewPath;
        result.previewSignature = previewSignature;
        if (!previewPath) {
          result.previewSrc = null;
        } else if (forcedRefreshActive) {
          const attemptMarker = (typeof forcedAttempts === 'number')
            ? ':' + forcedAttempts
            : ':force';
          const cacheKey = (forcedBaseKey || 'refresh') + attemptMarker;
          result.previewSrc = buildConfigPreviewSrc(previewPath, cacheKey);
        } else {
          const shouldAppendSignature = (!!previousSignature && previousSignature !== previewSignature) || hadPreviewQuery;
          if (shouldAppendSignature) {
            const cacheKey = previewSignature || previousSignature;
            result.previewSrc = cacheKey ? buildConfigPreviewSrc(previewPath, cacheKey) : buildConfigPreviewSrc(previewPath);
          } else {
            result.previewSrc = buildConfigPreviewSrc(previewPath);
          }
        }
        return result;
      }

      function mergeSavedConfigList(configs) {
        if (!Array.isArray(configs)) { return []; }
        const previousByPath = Object.create(null);
        if (Array.isArray(state.savedConfigs)) {
          state.savedConfigs.forEach(function (entry) {
            if (!entry || typeof entry !== 'object') { return; }
            const path = typeof entry.relativePath === 'string' ? entry.relativePath : null;
            if (!path) { return; }
            previousByPath[path] = entry;
          });
        }
        const result = [];
        configs.forEach(function (config) {
          if (!config || typeof config !== 'object') { return; }
          const path = typeof config.relativePath === 'string' ? config.relativePath : null;
          const base = path && Object.prototype.hasOwnProperty.call(previousByPath, path)
            ? previousByPath[path]
            : {};
          const merged = mergeSavedConfigEntry(base, config);
          if (merged) {
            result.push(merged);
          }
        });
        return result;
      }

      $scope.getSavedConfigs = function () {
        return Array.isArray(state.savedConfigs) ? state.savedConfigs : [];
      };

      $scope.hasSavedConfigs = function () {
        return Array.isArray(state.savedConfigs) && state.savedConfigs.length > 0;
      };

      $scope.getSavedConfigLabel = function (config) {
        return getSavedConfigDisplayName(config);
      };

      $scope.hasSavedConfigPreview = function (config) {
        if (!config) { return false; }
        if (Object.prototype.hasOwnProperty.call(config, 'hasPreviewImage')) {
          return !!config.hasPreviewImage;
        }
        return hasConfigPreview(config);
      };

      $scope.getSavedConfigPreviewSrc = function (config) {
        if (!config) { return null; }
        if (config.previewSrc && typeof config.previewSrc === 'string') {
          return config.previewSrc;
        }
        const path = resolveConfigPreviewPath(config);
        if (!path) { return null; }
        return buildConfigPreviewSrc(path);
      };

      $scope.canDeleteSavedConfig = function (config) {
        return isConfigDeletable(config);
      };

      $scope.isSavedConfigSelected = function (config) {
        if (!config || !state.selectedSavedConfig) { return false; }
        return state.selectedSavedConfig.relativePath === config.relativePath;
      };

      $scope.selectSavedConfig = function (config) {
        if (!config) {
          state.selectedSavedConfig = null;
          state.configNameInput = '';
          state.saveErrorMessage = null;
          return;
        }
        state.selectedSavedConfig = config;
        const displayName = getSavedConfigDisplayName(config);
        state.configNameInput = displayName || '';
        state.saveErrorMessage = null;
      };

      $scope.promptDeleteSavedConfig = function (config) {
        if (!isConfigDeletable(config)) { return; }
        state.deleteConfigDialog.config = config;
        state.deleteConfigDialog.visible = true;
        state.deleteConfigDialog.isDeleting = false;
      };

      $scope.cancelDeleteSavedConfig = function () {
        resetDeleteConfigDialog();
      };

      $scope.confirmDeleteSavedConfig = function () {
        if (state.deleteConfigDialog.isDeleting) { return; }
        const target = state.deleteConfigDialog.config;
        if (!target || !target.relativePath || !isConfigDeletable(target)) {
          resetDeleteConfigDialog();
          return;
        }
        state.deleteConfigDialog.isDeleting = true;
        resetSavedConfigPreviewTracking();
        scheduleSavedConfigRefresh(SAVED_CONFIG_FAST_REFRESH_INTERVAL_MS, true);
        const command = 'freeroam_vehiclePartsPainting.deleteSavedConfiguration(' + toLuaString(target.relativePath) + ')';
        sendExtensionCommand(command);
      };

      $scope.saveCurrentConfiguration = function () {
        if (state.isSavingConfig || state.showReplaceConfirmation) { return; }
        if (state.motionWarning.moving) { return; }
        const name = typeof state.configNameInput === 'string' ? state.configNameInput.trim() : '';
        if (!name) {
          state.saveErrorMessage = 'Please enter a configuration name.';
          return;
        }
        const result = resolveExistingConfig(name);
        if (!result.sanitized) {
          state.saveErrorMessage = 'Please enter a configuration name.';
          return;
        }
        state.saveErrorMessage = null;
        if (result.existing) {
          state.pendingConfigName = name;
          state.pendingSanitizedName = result.sanitized;
          state.pendingExistingConfig = result.existing;
          state.showReplaceConfirmation = true;
          return;
        }
        performSaveConfiguration(name, { sanitizedName: result.sanitized });
      };

      $scope.confirmReplaceSavedConfig = function () {
        if (state.isSavingConfig) { return; }
        const name = typeof state.pendingConfigName === 'string' ? state.pendingConfigName : null;
        if (!name) {
          clearPendingReplacement();
          return;
        }
        const replaceTarget = state.pendingExistingConfig || null;
        performSaveConfiguration(name, {
          replaceTarget: replaceTarget,
          sanitizedName: state.pendingSanitizedName
        });
      };

      $scope.cancelReplaceSavedConfig = function () {
        clearPendingReplacement();
      };

      $scope.spawnSavedConfiguration = function (config) {
        const target = config || state.selectedSavedConfig;
        if (!target || !target.relativePath) { return; }
        state.isSpawningConfig = true;
        const command = 'freeroam_vehiclePartsPainting.spawnSavedConfiguration(' + toLuaString(target.relativePath) + ')';
        sendExtensionCommand(command);
      };

      $scope.applyPaint = function () {
        if (!state.selectedPartPath || !$scope.editedPaints.length) { return; }
        const paints = viewToPaints($scope.editedPaints);
        if (!paints.length) { return; }
        const updatedLocally = updateLocalPartPaintState(state.selectedPartPath, paints, true);
        refreshCustomBadgeVisibility();
        if (updatedLocally) {
          computeFilteredParts();
        }
        const payload = {
          partPath: state.selectedPartPath,
          partName: state.selectedPart ? state.selectedPart.partName : null,
          slotPath: state.selectedPart ? state.selectedPart.slotPath : null,
          paints: paints
        };
        const command = 'freeroam_vehiclePartsPainting.applyPartPaintJson(' + toLuaString(JSON.stringify(payload)) + ')';
        sendExtensionCommand(command);
      };

      $scope.resetPaint = function () {
        if (!state.selectedPartPath) { return; }
        const partPath = state.selectedPartPath;
        const updatedLocally = updateLocalPartPaintState(partPath, null, false);
        refreshCustomBadgeVisibility();
        if (!updatedLocally) {
          const entry = getPartEntry(partPath);
          if (entry.part) {
            const baseClone = clonePaints(state.basePaints);
            const updatedPart = Object.assign({}, entry.part, {
              hasCustomPaint: false,
              customPaints: null,
              currentPaints: baseClone.length ? baseClone : []
            });
            applyPartReplacement(updatedPart, entry.index);
          }
        }
        computeFilteredParts();
        sendExtensionCommand('freeroam_vehiclePartsPainting.resetPartPaint(' + toLuaString(partPath) + ')');
      };

      $scope.showAllParts = function () {
        state.hoveredPartPath = null;
        sendShowAllCommand();
      };

      $scope.$on('$destroy', function () {
        cancelPresetHoldTimer();
        presetHoldTriggered = false;
        closeRemovePresetDialog();
        cancelSavedConfigRefreshTimer();
        resetSavedConfigPreviewTracking();
        resetPartLookup();
        resetTreeNodeLookup();
        clearCustomPaintState();
        clearExtensionAvailabilityRetry();
        clearExtensionLoadGuard();
        extensionCommandQueue.length = 0;
        extensionCommandProcessing = false;
        extensionAvailabilityCheckInFlight = false;
        extensionReady = false;
        state.hoveredPartPath = null;
        sendShowAllCommand();
      });

      $scope.$on('VehiclePartsPaintingRestoreApp', function () {
        markExtensionAvailable();
        $scope.$evalAsync(function () {
          $scope.restoreApp();
        });
      });

      $scope.$on('VehiclePartsPaintingState', function (event, data) {
        markExtensionAvailable();
        data = data || {};
        $scope.$evalAsync(function () {
          const previousVehicleId = state.vehicleId;
          state.vehicleId = data.vehicleId || null;
          const vehicleChanged = state.vehicleId !== previousVehicleId;
          state.motionWarning.vehicleId = state.vehicleId;

          if (Object.prototype.hasOwnProperty.call(data, 'colorPresets')) {
            updateColorPresets(data.colorPresets, { preserveExistingOnEmpty: true });
          }

          if (!state.vehicleId) {
            invalidateLiveryEditorSupport();
            clearPendingReplacement();
            clearCustomPaintState();
            state.basePaints = [];
            state.originalBasePaints = [];
            $scope.basePaintEditors = [];
            state.parts = [];
            resetPartLookup();
            state.partsTree = [];
            partsTreeDirty = false;
            resetTreeNodeLookup();
            state.filteredTree = [];
            state.filteredParts = [];
            state.filterResults = [];
            state.filteringActive = false;
            state.expandedNodes = {};
            state.savedConfigs = [];
            state.selectedSavedConfig = null;
            savedConfigsLoadedForVehicleId = null;
            state.configNameInput = '';
            state.isSavingConfig = false;
            state.isSpawningConfig = false;
            state.saveErrorMessage = null;
            state.hasUserSelectedPart = false;
            state.hoveredPartPath = null;
            resetDeleteConfigDialog();
            setSelectedPart(null);
            sendShowAllCommand();
            refreshCustomBadgeVisibility();
            cancelSavedConfigRefreshTimer();
            resetSavedConfigPreviewTracking();
            state.motionWarning.moving = false;
            state.motionWarning.dialogVisible = false;
            state.motionWarning.acknowledged = false;
            state.motionWarning.pending = false;
            state.motionWarning.speed = 0;
            state.motionWarning.vehicleId = null;
            state.randomizerCollapsed = true;
            return;
          }

          if (vehicleChanged || state.liveryEditorSupported === null) {
            refreshLiveryEditorSupport();
          }

          if (vehicleChanged) {
            clearPendingReplacement();
            clearCustomPaintState();
            state.filterText = '';
            state.filterResults = [];
            state.filteringActive = false;
            state.expandedNodes = {};
            state.savedConfigs = [];
            state.selectedSavedConfig = null;
            state.configNameInput = '';
            state.isSavingConfig = false;
            state.isSpawningConfig = false;
            state.saveErrorMessage = null;
            state.hasUserSelectedPart = false;
            state.hoveredPartPath = null;
            resetDeleteConfigDialog();
            setSelectedPart(null);
            sendShowAllCommand();
            resetSavedConfigPreviewTracking();
            state.motionWarning.moving = false;
            state.motionWarning.dialogVisible = false;
            state.motionWarning.acknowledged = false;
            state.motionWarning.pending = false;
            state.motionWarning.speed = 0;
            state.motionWarning.vehicleId = state.vehicleId;
          }

          if (!vehicleChanged) {
            clearCustomPaintState();
          }

          const incomingBasePaints = Array.isArray(data.basePaints) ? clonePaints(data.basePaints) : [];
          let incomingOriginal = null;
          if (Object.prototype.hasOwnProperty.call(data, 'originalBasePaints')) {
            incomingOriginal = Array.isArray(data.originalBasePaints) ? clonePaints(data.originalBasePaints) : [];
          } else if (!vehicleChanged && Array.isArray(state.originalBasePaints)) {
            incomingOriginal = clonePaints(state.originalBasePaints);
          } else {
            incomingOriginal = clonePaints(incomingBasePaints);
          }
          state.basePaints = incomingBasePaints;
          state.originalBasePaints = incomingOriginal;
          syncBasePaintEditorsFromState();
          state.parts = Array.isArray(data.parts) ? data.parts : [];
          rebuildPartLookup();
          rebuildCurrentPartsTree();
          refreshCustomBadgeVisibility();

          computeFilteredParts();
          state.isSpawningConfig = false;
          state.isSavingConfig = false;
        });
      });

      $scope.$on('VehiclePartsPaintingApplyResult', function (event, data) {
        markExtensionAvailable();
        $scope.$evalAsync(function () {
          handleRandomizerApplyResult(data || {});
        });
      });

      $scope.$on('VehiclePartsPaintingMotionState', function (event, data) {
        markExtensionAvailable();
        data = data || {};
        $scope.$evalAsync(function () {
          const reportedVehicleId = (data.vehicleId === false || data.vehicleId === null || data.vehicleId === undefined)
            ? null
            : data.vehicleId;
          const speed = typeof data.speed === 'number' ? data.speed : 0;

          if (!state.vehicleId) {
            state.motionWarning.moving = false;
            state.motionWarning.dialogVisible = false;
            state.motionWarning.acknowledged = false;
            state.motionWarning.pending = false;
            state.motionWarning.speed = 0;
            state.motionWarning.vehicleId = reportedVehicleId;
            return;
          }

          if (reportedVehicleId !== null && reportedVehicleId !== state.vehicleId) {
            return;
          }

          const vehicleChanged = reportedVehicleId !== state.motionWarning.vehicleId;
          if (vehicleChanged) {
            state.motionWarning.vehicleId = reportedVehicleId;
            state.motionWarning.acknowledged = false;
            state.motionWarning.pending = false;
          }

          const moving = !!data.moving && reportedVehicleId !== null;
          state.motionWarning.moving = moving;
          state.motionWarning.speed = speed;

          if (!moving) {
            state.motionWarning.dialogVisible = false;
            state.motionWarning.acknowledged = false;
            state.motionWarning.pending = false;
          } else if (!state.motionWarning.acknowledged) {
            if (state.minimized) {
              state.motionWarning.dialogVisible = false;
              state.motionWarning.pending = true;
            } else {
              state.motionWarning.dialogVisible = true;
              state.motionWarning.pending = false;
            }
          } else {
            state.motionWarning.pending = false;
          }
        });
      });

      $scope.$on('VehiclePartsPaintingSavedConfigs', function (event, data) {
        markExtensionAvailable();
        data = data || {};
        $scope.$evalAsync(function () {
          const payloadVehicleId = data.vehicleId || null;
          if (payloadVehicleId && state.vehicleId && payloadVehicleId === state.vehicleId) {
            savedConfigsLoadedForVehicleId = payloadVehicleId;
          }
          const wasSaving = state.isSavingConfig;
          const hadPendingReplacement = !!state.showReplaceConfirmation;
          const pendingName = typeof state.pendingConfigName === 'string'
            ? state.pendingConfigName
            : null;
          const pendingSanitized = typeof state.pendingSanitizedName === 'string'
            ? state.pendingSanitizedName
            : null;
          const rawConfigs = Array.isArray(data.configs)
            ? data.configs.filter(function (config) { return config && typeof config === 'object'; })
            : [];
          const configs = mergeSavedConfigList(rawConfigs);

          const previousSelection = state.selectedSavedConfig ? state.selectedSavedConfig.relativePath : null;
          state.savedConfigs = configs;

          let preservePendingReplacement = false;
          if (hadPendingReplacement) {
            const lookupName = pendingSanitized || pendingName;
            if (lookupName) {
              const updated = resolveExistingConfig(lookupName);
              if (updated && updated.existing) {
                state.pendingExistingConfig = updated.existing;
                state.pendingSanitizedName = updated.sanitized || pendingSanitized || null;
                state.pendingConfigName = pendingName !== null
                  ? pendingName
                  : (updated.sanitized || lookupName);
                state.showReplaceConfirmation = true;
                preservePendingReplacement = true;
              }
            }
          }

          if (!preservePendingReplacement) {
            clearPendingReplacement();
          }

          state.deleteConfigDialog.isDeleting = false;
          if (state.deleteConfigDialog.visible) {
            const pending = state.deleteConfigDialog.config;
            if (pending && pending.relativePath) {
              const updated = configs.find(function (entry) { return entry.relativePath === pending.relativePath; });
              if (updated) {
                state.deleteConfigDialog.config = updated;
              } else {
                resetDeleteConfigDialog();
              }
            } else {
              resetDeleteConfigDialog();
            }
          }

          if (!configs.length) {
            state.selectedSavedConfig = null;
          } else {
            let selected = null;
            if (previousSelection) {
              selected = configs.find(function (entry) { return entry.relativePath === previousSelection; });
            }
            if (!selected) {
              selected = configs[0];
            }
            state.selectedSavedConfig = selected || null;
          }

          state.isSavingConfig = false;
          state.isSpawningConfig = false;
          if (wasSaving) {
            state.configNameInput = '';
            state.saveErrorMessage = null;
          }

          if (state.vehicleId) {
            const hasPendingPreview = updateSavedConfigPreviewTracking(configs);
            if (hasPendingPreview) {
              scheduleSavedConfigRefresh(SAVED_CONFIG_FAST_REFRESH_INTERVAL_MS, true);
            } else {
              cancelSavedConfigRefreshTimer();
            }
          } else {
            cancelSavedConfigRefreshTimer();
            resetSavedConfigPreviewTracking();
          }
        });
      });

      $scope.$on('SettingsChanged', function (event, data) {
        data = data || {};
        const values = data.values || {};
        if (!values || !Object.prototype.hasOwnProperty.call(values, 'userPaintPresets')) { return; }
        const presets = decodeSettingsPresetArray(values.userPaintPresets);
        $scope.$evalAsync(function () {
          updateColorPresets(presets);
        });
      });

      $scope.$watch(function () {
        if (!colorPickerState.working) { return null; }
        const color = ensureColorObject(colorPickerState.working);
        return [color.r, color.g, color.b].join(',');
      }, function (newValue, oldValue) {
        if (!newValue || newValue === oldValue || suppressHsvSync) { return; }
        syncActiveHsvFromWorking();
      });

      $scope.$on('$destroy', function () {
        stopHsvRectDrag();
        cancelSavedConfigRefreshTimer();
      });

      handleVehicleChange();
      refreshCustomBadgeVisibility();
    }]
  };
}]);
