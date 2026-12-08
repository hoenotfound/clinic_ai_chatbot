import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../context/AuthContext";
import { useToasts, ToastContainer } from "../components/Toast";
import Spinner from "../components/Spinner";
import { getBusinessTerminology, getSettingsTabs } from "../utils/businessTerminology";

const TAB_IDS = [
  "general",
  "branches",
  "hours",
  "services",
  "aliases",
  "faqs",
  "promotions",
  "aiBehavior",
  "escalation",
];

const inputClass =
  "min-h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20";
const textareaClass = `${inputClass} resize-y`;
const labelClass = "mb-1.5 block text-xs font-semibold text-[var(--color-text-muted)]";

function capitalize(value) {
  const text = String(value || "").trim();
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : text;
}

function cleanStrings(items) {
  return (items || []).map((item) => String(item || "").trim()).filter(Boolean);
}

function isValidWhatsapp(value) {
  const input = String(value || "").trim();
  if (!input) return true;
  if (/^https?:\/\/(?:api\.)?whatsapp\.com\//i.test(input)) return true;
  if (/^https?:\/\/wa\.me\/\d{8,15}(?:\?.*)?$/i.test(input)) return true;
  const compact = input.replace(/[\s()\-]/g, "");
  return /^\+?\d{8,15}$/.test(compact);
}

function isIsoDate(value) {
  if (!value) return true;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function formatPromotionDate(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value || "";
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export default function Settings() {
  const { user, permissions } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const initialTab = TAB_IDS.includes(requestedTab) ? requestedTab : "general";
  const [config, setConfig] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [activeTab, setActiveTab] = useState(initialTab);
  const { toasts, showToast, dismissToast } = useToasts();

  const notificationsItem = { id: "notifications", label: "Notifications", to: "/settings/notifications" };
  const appearanceItem = { id: "appearance", label: "Appearance", to: "/settings/appearance" };
  const teamItem = permissions.manage_users
    ? { id: "team", label: "Team & Access", to: "/settings/team" }
    : null;
  const clientSetupItem = user?.role === "admin"
    ? { id: "client-setup", label: "Client Setup", to: "/settings/client-setup" }
    : null;
  const goLiveItem = user?.role === "admin"
    ? { id: "go-live", label: "Go Live", to: "/settings/go-live" }
    : null;
  const setupItem = user?.role === "admin"
    ? { id: "setup", label: "Setup Status", to: "/settings/setup" }
    : null;
  const advancedConfigItem = user?.role === "admin"
    ? { id: "advanced-config", label: "Advanced Config", to: "/settings/advanced-config" }
    : null;
  const destinationItems = [notificationsItem, appearanceItem, teamItem, clientSetupItem, goLiveItem, setupItem, advancedConfigItem].filter(Boolean);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    api
      .getConfig()
      .then((data) => {
        if (!cancelled) setConfig(data);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err.message || "Failed to load settings.");
      });
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  useEffect(() => {
    const tab = searchParams.get("tab");
    const nextTab = TAB_IDS.includes(tab) ? tab : "general";
    setActiveTab((current) => (current === nextTab ? current : nextTab));
  }, [searchParams]);

  function handleSaved(updatedConfig) {
    setConfig(updatedConfig);
    showToast("Settings saved.", "info");
  }

  function handleError(message) {
    showToast(message, "error");
  }

  function retryLoad() {
    setConfig(null);
    setLoadError(null);
    setReloadToken((value) => value + 1);
  }

  function selectConfigTab(id) {
    setActiveTab(id);
    if (id === "general") {
      setSearchParams({}, { replace: true });
    } else {
      setSearchParams({ tab: id }, { replace: true });
    }
  }

  function handleSectionChange(value) {
    if (TAB_IDS.includes(value)) {
      selectConfigTab(value);
      return;
    }
    const item = destinationItems.find((entry) => entry.id === value);
    if (item) navigate(item.to);
  }

  if (loadError) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--color-bg)] px-4 sm:px-6">
        <div className="w-full max-w-md rounded-3xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 text-center shadow-sm sm:p-8">
          <h1 className="font-display text-lg font-bold">Couldn't load settings</h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--color-danger)]">{loadError}</p>
          <button
            type="button"
            onClick={retryLoad}
            className="mt-5 h-11 rounded-xl bg-[var(--color-primary)] px-4 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-primary-hover)]"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--color-bg)]">
        <Spinner className="h-6 w-6 text-[var(--color-text-muted)]" />
      </div>
    );
  }

  const ui = getBusinessTerminology(config);
  const tabs = getSettingsTabs(config);
  const systemItems = [clientSetupItem, goLiveItem, setupItem, advancedConfigItem].filter(Boolean);

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-[var(--color-bg)] xl:flex-row">
      <aside className="hidden h-full w-60 shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)] xl:flex">
        <div className="border-b border-[var(--color-border)] px-5 py-5">
          <h1 className="font-display text-lg font-bold">Settings</h1>
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--color-text-muted)]">
            Bot & {ui.businessNoun} configuration
          </p>
        </div>
        <nav aria-label="Settings sections" className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">
          <div className="space-y-1">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-current={activeTab === tab.id ? "page" : undefined}
                onClick={() => selectConfigTab(tab.id)}
                className={`min-h-10 w-full rounded-xl px-3 text-left text-sm font-medium transition-colors ${
                  activeTab === tab.id
                    ? "bg-[var(--color-primary-light)] font-semibold text-[var(--color-primary)]"
                    : "text-[var(--color-text-muted)] hover:bg-[var(--color-bg)] hover:text-[var(--color-text)]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="mt-3 border-t border-[var(--color-border)] pt-3">
            <p className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--color-text-muted)]">
              Preferences
            </p>
            <button
              type="button"
              onClick={() => navigate(notificationsItem.to)}
              className="min-h-10 w-full rounded-xl px-3 text-left text-sm font-medium text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg)] hover:text-[var(--color-text)]"
            >
              {notificationsItem.label}
            </button>
            <button type="button" onClick={() => navigate(appearanceItem.to)}
              className="min-h-10 w-full rounded-xl px-3 text-left text-sm font-medium text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg)] hover:text-[var(--color-text)]">
              {appearanceItem.label}
            </button>
          </div>

          {teamItem && (
            <div className="mt-3 border-t border-[var(--color-border)] pt-3">
              <p className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--color-text-muted)]">
                Administration
              </p>
              <button
                type="button"
                onClick={() => navigate(teamItem.to)}
                className="min-h-10 w-full rounded-xl px-3 text-left text-sm font-medium text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg)] hover:text-[var(--color-text)]"
              >
                {teamItem.label}
              </button>
            </div>
          )}

          {systemItems.length > 0 && (
            <div className="mt-3 border-t border-[var(--color-border)] pt-3">
              <p className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--color-text-muted)]">
                System
              </p>
              {systemItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.to)}
                  className="min-h-10 w-full rounded-xl px-3 text-left text-sm font-medium text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg)] hover:text-[var(--color-text)]"
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </nav>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="shrink-0 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-4 sm:px-5 xl:hidden">
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3">
            <h1 className="font-display text-xl font-bold">Settings</h1>
            <label className="min-w-0">
              <span className="sr-only">Section</span>
              <select
                aria-label="Settings section"
              value={activeTab}
              onChange={(event) => handleSectionChange(event.target.value)}
              className="h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-sm font-semibold text-[var(--color-text)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20"
            >
              <optgroup label={ui.businessAndAiLabel}>
                {tabs.map((tab) => <option key={tab.id} value={tab.id}>{tab.label}</option>)}
              </optgroup>
              <optgroup label="Preferences">
                <option value={notificationsItem.id}>{notificationsItem.label}</option>
                <option value={appearanceItem.id}>{appearanceItem.label}</option>
              </optgroup>
              {teamItem && (
                <optgroup label="Administration">
                  <option value={teamItem.id}>{teamItem.label}</option>
                </optgroup>
              )}
              {systemItems.length > 0 && (
                <optgroup label="System">
                  {systemItems.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </optgroup>
              )}
              </select>
            </label>
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto px-3.5 py-4 sm:px-5 sm:py-6 lg:px-8 lg:py-8">
          <div className="w-full max-w-3xl pb-8">
            <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-sm sm:rounded-3xl sm:p-6 lg:p-7">
              {activeTab === "general" && <GeneralTab config={config} onSaved={handleSaved} onError={handleError} />}
              {activeTab === "branches" && <BranchesTab config={config} onSaved={handleSaved} onError={handleError} />}
              {activeTab === "hours" && <HoursContactTab config={config} onSaved={handleSaved} onError={handleError} />}
              {activeTab === "services" && <ServicesTab config={config} onSaved={handleSaved} onError={handleError} />}
              {activeTab === "aliases" && <AliasesTab config={config} onSaved={handleSaved} onError={handleError} />}
              {activeTab === "faqs" && <FaqsTab config={config} onSaved={handleSaved} onError={handleError} />}
              {activeTab === "promotions" && <PromotionsTab config={config} onSaved={handleSaved} onError={handleError} />}
              {activeTab === "aiBehavior" && <AiBehaviorTab config={config} onSaved={handleSaved} onError={handleError} />}
              {activeTab === "escalation" && <EscalationTab config={config} onSaved={handleSaved} onError={handleError} />}
            </section>
          </div>
        </main>
      </div>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

function SectionHeading({ title, description }) {
  return (
    <div className="mb-5 sm:mb-6">
      <h2 className="font-display text-lg font-bold sm:text-xl">{title}</h2>
      {description && <p className="mt-1 text-xs leading-relaxed text-[var(--color-text-muted)] sm:text-sm">{description}</p>}
    </div>
  );
}

function Field({ label, hint, children }) {
  return (
    <div className="mb-5 last:mb-0">
      <label className={labelClass}>{label}</label>
      {children}
      {hint && <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--color-text-muted)]">{hint}</p>}
    </div>
  );
}

function SaveButton({ saving, onClick, label = "Save changes" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={saving}
      className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--color-primary)] px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--color-primary-hover)] disabled:opacity-50 sm:w-auto"
    >
      {saving && <Spinner />}
      {saving ? "Saving…" : label}
    </button>
  );
}

function RepeatableListEditor({ items, fields, onChange, emptyItem, addLabel, onError }) {
  function updateItem(idx, key, value) {
    const next = items.slice();
    next[idx] = { ...next[idx], [key]: value };
    onChange(next);
  }
  function removeItem(idx) {
    onChange(items.filter((_, i) => i !== idx));
  }
  function addItem() {
    onChange([...items, { ...emptyItem }]);
  }

  return (
    <div className="space-y-3">
      {items.map((item, idx) => (
        <div key={idx} className="relative rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3.5 sm:p-4">
          <div className="mb-3 flex min-h-8 items-center pr-11">
            <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--color-text-muted)]">Entry {idx + 1}</p>
          </div>
          <button
            type="button"
            onClick={() => removeItem(idx)}
            aria-label={`Remove entry ${idx + 1}`}
            title="Remove"
            className="absolute right-2 top-2 flex h-10 w-10 items-center justify-center rounded-xl text-sm text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-danger-light)] hover:text-[var(--color-danger)]"
          >
            ✕
          </button>
          <div className="grid gap-3">
            {fields.map((f) => (
              <div key={f.key}>
                <label className="mb-1 block text-[11px] font-semibold text-[var(--color-text-muted)]">{f.label}</label>
                {f.type === "packages" ? (
                  <PromotionPackagesEditor
                    items={Array.isArray(item[f.key]) ? item[f.key] : []}
                    onChange={(value) => updateItem(idx, f.key, value)}
                    onError={onError}
                  />
                ) : f.type === "checkbox" ? (
                  <label className="flex min-h-11 items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-sm">
                    <input
                      type="checkbox"
                      checked={item[f.key] === true}
                      onChange={(e) => updateItem(idx, f.key, e.target.checked)}
                    />
                    <span>{f.checkboxLabel || "Enabled"}</span>
                  </label>
                ) : f.type === "image" ? (
                  <ImageFieldEditor
                    value={item[f.key] ?? ""}
                    onChange={(value) => updateItem(idx, f.key, value)}
                    onError={onError}
                  />
                ) : f.type === "textarea" ? (
                  <textarea
                    rows={f.rows || 2}
                    className={textareaClass}
                    value={item[f.key] ?? ""}
                    placeholder={f.placeholder}
                    onChange={(e) => updateItem(idx, f.key, e.target.value)}
                  />
                ) : f.type === "select" ? (
                  <select
                    className={inputClass}
                    value={item[f.key] ?? ""}
                    onChange={(e) => updateItem(idx, f.key, e.target.value)}
                  >
                    <option value="">{f.placeholder || "Choose an option"}</option>
                    {(f.options || []).map((option) => <option key={option} value={option}>{option}</option>)}
                  </select>
                ) : (
                  <input
                    type={f.type || "text"}
                    className={inputClass}
                    value={item[f.key] ?? ""}
                    placeholder={f.placeholder}
                    onChange={(e) => updateItem(idx, f.key, e.target.value)}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
      <button
        type="button"
        onClick={addItem}
        className="h-11 w-full rounded-xl border border-dashed border-[var(--color-border)] px-3 text-sm font-semibold text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg)] hover:text-[var(--color-text)]"
      >
        + {addLabel}
      </button>
    </div>
  );
}

const MAX_PROMO_IMAGE_BYTES = 5 * 1024 * 1024;
const PROMO_IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

function ImageFieldEditor({
  value,
  onChange,
  onError,
  uploadImage = null,
  alt = "Promotion graphic",
  allowUrl = true,
}) {
  const fileInputRef = useRef(null);
  const [uploading, setUploading] = useState(false);

  async function handleFilePicked(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!PROMO_IMAGE_TYPES.has(file.type)) {
      onError("Please choose a JPG or PNG image.");
      return;
    }
    if (file.size > MAX_PROMO_IMAGE_BYTES) {
      onError("That image is larger than 5MB. Please choose a smaller file.");
      return;
    }
    setUploading(true);
    try {
      const { url } = uploadImage
        ? await uploadImage(file)
        : await api.uploadPromoImage(file);
      onChange(url);
    } catch (err) {
      onError(err.message || "Couldn't upload that image.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div>
      {value && (
        <img
          src={value}
          alt={alt}
          className="mb-3 max-h-72 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] object-contain"
        />
      )}
      <div className="flex items-center gap-2">
        <input ref={fileInputRef} type="file" accept="image/jpeg,image/png" onChange={handleFilePicked} className="hidden" />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
          className="inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--color-border)] px-3 text-xs font-semibold transition-colors hover:bg-[var(--color-surface)] disabled:opacity-50 sm:h-10 sm:flex-none sm:rounded-lg"
        >
          {uploading && <Spinner className="h-3 w-3" />}
          {uploading ? "Uploading…" : value ? "Replace image" : "Upload image"}
        </button>
        {value && !uploading && (
          <button
            type="button"
            onClick={() => onChange("")}
            className="h-11 min-w-0 flex-1 rounded-xl px-3 text-xs font-semibold text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-danger-light)] hover:text-[var(--color-danger)] sm:h-10 sm:flex-none sm:rounded-lg"
          >
            Remove
          </button>
        )}
      </div>
      {allowUrl && (
        <details className="mt-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2">
          <summary className="min-h-10 cursor-pointer py-2 text-[11px] font-semibold text-[var(--color-text-muted)]">
            Advanced · use image URL
          </summary>
          <input
            className={`${inputClass} mt-2 text-xs`}
            value={value}
            placeholder="https://..."
            onChange={(e) => onChange(e.target.value)}
          />
        </details>
      )}
    </div>
  );
}

function PromotionAliasChips({ items, onChange }) {
  const [draft, setDraft] = useState("");

  function addDraft() {
    const value = draft.trim();
    if (!value) return;
    const exists = items.some((item) => String(item).trim().toLowerCase() === value.toLowerCase());
    if (!exists) onChange([...items, value]);
    setDraft("");
  }

  function onKeyDown(event) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addDraft();
    }
  }

  return (
    <div>
      {items.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {items.map((item, index) => (
            <span key={`${item}-${index}`} className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--color-bg)] px-2.5 py-1 text-xs">
              <span className="truncate">{item}</span>
              <button
                type="button"
                onClick={() => onChange(items.filter((_, itemIndex) => itemIndex !== index))}
                aria-label={`Remove ${item}`}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-base leading-none text-[var(--color-text-muted)] hover:bg-[var(--color-danger-light)] hover:text-[var(--color-danger)]"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <input
          className={`${inputClass} min-w-0 flex-1`}
          value={draft}
          placeholder="e.g. 子宫套餐, 7合1"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
         
        />
        <button
          type="button"
          onClick={addDraft}
          className="h-11 shrink-0 rounded-xl border border-[var(--color-border)] px-3 text-xs font-semibold"
        >
          Add
        </button>
      </div>
      <p className="mt-1.5 text-[11px] text-[var(--color-text-muted)]">Add the words customers may naturally use for this package.</p>
    </div>
  );
}

function cleanMediaTranslations(value = {}) {
  return Object.fromEntries(
    [
      ["en", "English"],
      ["ms", "Bahasa Malaysia"],
      ["zh", "中文"],
    ]
      .map(([key]) => {
        const entry = value?.[key] || {};
        const imageUrl = String(entry?.imageUrl || "").trim();
        const caption = String(entry?.caption || "").trim();
        return [
          key,
          {
            ...(imageUrl ? { imageUrl } : {}),
            ...(caption ? { caption } : {}),
          },
        ];
      })
      .filter(([, entry]) => entry.imageUrl || entry.caption)
  );
}

function hasMediaTranslation(value = {}) {
  return Object.values(value || {}).some(
    (entry) =>
      String(entry?.imageUrl || "").trim() ||
      String(entry?.caption || "").trim()
  );
}

function MediaTranslationsEditor({
  value = {},
  onChange,
  onError,
  uploadImage = null,
  allowUrl = true,
  title = "Language-specific media",
}) {
  const languages = [
    ["en", "English"],
    ["ms", "Bahasa Malaysia"],
    ["zh", "中文"],
  ];

  function updateLanguage(language, patch) {
    onChange({
      ...(value || {}),
      [language]: {
        ...(value?.[language] || {}),
        ...patch,
      },
    });
  }

  return (
    <details className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2">
      <summary className="min-h-11 cursor-pointer py-3 text-xs font-semibold text-[var(--color-primary)]">
        {title}
      </summary>
      <p className="mt-2 text-[11px] leading-5 text-[var(--color-text-muted)]">
        Optional. The customer&apos;s detected language uses the matching version. Leave an image or caption blank to fall back to the default version above.
      </p>
      <div className="mt-3 grid gap-3">
        {languages.map(([key, label]) => (
          <div key={key} className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3">
            <p className="text-xs font-bold">{label}</p>
            <div className="mt-3 grid gap-3">
              <div>
                <label className={labelClass}>Caption <span className="font-normal">(optional override)</span></label>
                <textarea
                  rows={2}
                  maxLength={1000}
                  className={textareaClass}
                  value={value?.[key]?.caption || ""}
                  onChange={(event) =>
                    updateLanguage(key, { caption: event.target.value })
                  }
                />
              </div>
              <div>
                <label className={labelClass}>Image <span className="font-normal">(optional override)</span></label>
                <ImageFieldEditor
                  value={value?.[key]?.imageUrl || ""}
                  onChange={(imageUrl) => updateLanguage(key, { imageUrl })}
                  onError={onError}
                  uploadImage={uploadImage}
                  allowUrl={allowUrl}
                  alt={`${label} media version`}
                />
              </div>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function cleanPromotionFollowUpTranslations(value = {}) {
  return Object.fromEntries(
    [
      ["en", "English"],
      ["ms", "Bahasa Malaysia"],
      ["zh", "中文"],
    ]
      .map(([key]) => [key, String(value?.[key] || "").trim()])
      .filter(([, message]) => message)
  );
}

function hasPromotionFollowUpTranslation(value = {}) {
  return Object.values(value || {}).some((message) => String(message || "").trim());
}

function PromotionFollowUpTranslationsEditor({ value = {}, onChange }) {
  const languages = [
    ["en", "English"],
    ["ms", "Bahasa Malaysia"],
    ["zh", "中文"],
  ];
  return (
    <details className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2">
      <summary className="min-h-11 cursor-pointer py-3 text-xs font-semibold text-[var(--color-primary)]">
        Language-specific follow-up copy
      </summary>
      <p className="mt-2 text-[11px] leading-5 text-[var(--color-text-muted)]">
        Optional. The matching customer language is used when available; otherwise the default first follow-up offer above is used.
      </p>
      <div className="mt-3 grid gap-3">
        {languages.map(([key, label]) => (
          <div key={key}>
            <div className="flex items-center justify-between gap-3">
              <label className="text-[11px] font-semibold">{label}</label>
              <span className="text-[10px] text-[var(--color-text-muted)]">
                {String(value?.[key] || "").length}/1000
              </span>
            </div>
            <textarea
              rows={2}
              maxLength={1000}
              className={textareaClass}
              value={value?.[key] || ""}
              onChange={(event) => onChange({
                ...(value || {}),
                [key]: event.target.value,
              })}
            />
          </div>
        ))}
      </div>
    </details>
  );
}

function PromotionPriceFields({ pricing, onChange }) {
  // Verified quantities must be supplied by clinic staff, never inferred from
  // "First Trial", promotional graphics, or model output.
  const makePrice = (offer, normal, sessionsIncluded) => (
    offer === null ? undefined : {
      currency: "MYR",
      offer,
      ...(normal === null ? {} : { normal }),
      ...(sessionsIncluded === null ? {} : { sessionsIncluded }),
    }
  );
  const updatePrice = (field, raw) => {
    const amount = raw === "" ? null : Number(raw);
    const offer = field === "offer" ? amount : pricing?.offer ?? null;
    const normal = field === "normal" ? amount : pricing?.normal ?? null;
    // A price edit must not silently drop a previously confirmed session count.
    onChange(makePrice(offer, normal, pricing?.sessionsIncluded ?? null));
  };
  const updateSessions = (raw) => {
    const amount = raw === "" ? null : Number(raw);
    onChange(makePrice(pricing?.offer ?? null, pricing?.normal ?? null, amount));
  };
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
      <p className="text-xs font-semibold">Verified MYR prices (optional)</p>
      <p className="mt-1 text-xs text-[var(--color-text-muted)]">
        Enter verified numeric amounts. A session count is optional and should only be set when the clinic has confirmed exactly how many sessions the offer includes.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div>
          <label className={labelClass}>Current offer price (RM)</label>
          <input type="number" min="1" max="1000000" step="1" className={inputClass}
            value={pricing?.offer ?? ""}
            onChange={(event) => updatePrice("offer", event.target.value)} />
        </div>
        <div>
          <label className={labelClass}>Normal price (RM, optional)</label>
          <input type="number" min="1" max="1000000" step="1" className={inputClass}
            disabled={pricing?.offer == null}
            value={pricing?.normal ?? ""}
            onChange={(event) => updatePrice("normal", event.target.value)} />
        </div>
        <div>
          <label className={labelClass}>Sessions included (optional)</label>
          <input type="number" min="1" max="20" step="1" className={inputClass}
            disabled={pricing?.offer == null}
            value={pricing?.sessionsIncluded ?? ""}
            onChange={(event) => updateSessions(event.target.value)} />
          <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">
            Leave blank if unverified; never assume one session.
          </p>
        </div>
      </div>
    </div>
  );
}

function PromotionPackagesEditor({ items, onChange, onError }) {
  const [openIndex, setOpenIndex] = useState(null);

  function updatePackage(index, key, value) {
    const next = items.slice();
    next[index] = { ...next[index], [key]: value };
    onChange(next);
  }

  function removePackage(index) {
    onChange(items.filter((_, itemIndex) => itemIndex !== index));
    setOpenIndex((current) => {
      if (current === index) return null;
      if (current != null && current > index) return current - 1;
      return current;
    });
  }

  function addPackage() {
    const next = [
      ...items,
      { name: "", title: "", aliases: [], imageUrl: "", caption: "", pricing: undefined, mediaTranslations: {}, followUpMessage: "", followUpImageUrl: "", followUpTranslations: {} },
    ];
    onChange(next);
    setOpenIndex(next.length - 1);
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-[var(--color-bg)] px-3.5 py-3 text-xs leading-5 text-[var(--color-text-muted)]">
        A general price/package enquiry sends all options. If a customer names one package, only that package is sent.
      </div>

      {items.map((item, index) => {
        const expanded = openIndex === index;
        const packageName = item.name?.trim() || `Package ${index + 1}`;
        const subtitle = item.title?.trim() || (item.imageUrl ? "Image added" : "Details not completed");
        return (
          <div key={index} className="overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]">
            <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-3 p-3 sm:flex sm:items-center">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] text-[10px] text-[var(--color-text-muted)]">
                {item.imageUrl ? <img src={item.imageUrl} alt="" className="h-full w-full object-contain" /> : "No image"}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold">{packageName}</p>
                <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-[var(--color-text-muted)]">{subtitle}</p>
                {item.aliases?.length > 0 && (
                  <p className="mt-1 truncate text-[10px] text-[var(--color-text-muted)]">
                    Also called: {item.aliases.join(", ")}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setOpenIndex(expanded ? null : index)}
                className="col-span-2 h-11 w-full rounded-xl border border-[var(--color-border)] px-3 text-xs font-semibold sm:h-10 sm:w-auto sm:shrink-0"
              >
                {expanded ? "Collapse package" : "Edit package"}
              </button>
            </div>

            {expanded && (
              <div className="border-t border-[var(--color-border)] bg-[var(--color-bg)] p-3 sm:p-4">
                <div className="grid gap-4">
                  <div>
                    <label className={labelClass}>Package name</label>
                    <input
                      className={inputClass}
                      value={item.name || ""}
                      placeholder="Package A"
                      onChange={(e) => updatePackage(index, "name", e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Package title / description</label>
                    <input
                      className={inputClass}
                      value={item.title || ""}
                      placeholder="全身深层调理 + 骨盆全身体态调整（7合1）"
                      onChange={(e) => updatePackage(index, "title", e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Customer may also call this</label>
                    <PromotionAliasChips
                      items={Array.isArray(item.aliases) ? item.aliases : []}
                      onChange={(value) => updatePackage(index, "aliases", value)}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Promotion image</label>
                    <ImageFieldEditor
                      value={item.imageUrl || ""}
                      onChange={(value) => updatePackage(index, "imageUrl", value)}
                      onError={onError}
                    />
                  </div>
                  <PromotionPriceFields pricing={item.pricing}
                    onChange={(pricing) => updatePackage(index, "pricing", pricing)} />
                  <label className="flex items-start gap-3 rounded-xl border border-[var(--color-border)] p-3 text-xs">
                    <input type="checkbox" checked={item.automaticMediaHold === true}
                      onChange={(e) => updatePackage(index, "automaticMediaHold", e.target.checked)} />
                    <span>Pause this package. A paused package also pauses automatic sending for its campaign until staff clears it.</span>
                  </label>
                  <div>
                    <label className={labelClass}>Caption sent with this image</label>
                    <textarea
                      rows={3}
                      className={textareaClass}
                      value={item.caption || ""}
                      onChange={(e) => updatePackage(index, "caption", e.target.value)}
                    />
                  </div>
                  <MediaTranslationsEditor
                    title="English / BM / 中文 promotion versions"
                    value={item.mediaTranslations || {}}
                    onChange={(value) => updatePackage(index, "mediaTranslations", value)}
                    onError={onError}
                  />
                  <div>
                    <label className={labelClass}>First follow-up offer</label>
                    <textarea
                      rows={2}
                      className={textareaClass}
                      value={item.followUpMessage || ""}
                      placeholder="Optional: sent on the first automated follow-up after a price/package enquiry"
                      onChange={(e) => updatePackage(index, "followUpMessage", e.target.value)}
                    />
                    <p className="mt-1.5 text-[11px] leading-5 text-[var(--color-text-muted)]">
                      Kept out of the normal AI reply. If this package is clearly identified, this exact text can be used for the first follow-up.
                    </p>
                  </div>
                  <div>
                    <label className={labelClass}>First follow-up graphic <span className="font-normal">(optional)</span></label>
                    <ImageFieldEditor
                      value={item.followUpImageUrl || ""}
                      onChange={(value) => updatePackage(index, "followUpImageUrl", value)}
                      onError={onError}
                    />
                    <p className="mt-1.5 text-[11px] leading-5 text-[var(--color-text-muted)]">
                      Sent only together with this package&apos;s First follow-up offer. It does not replace the promotion image sent on the original price enquiry.
                    </p>
                  </div>
                  <PromotionFollowUpTranslationsEditor
                    value={item.followUpTranslations || {}}
                    onChange={(value) => updatePackage(index, "followUpTranslations", value)}
                  />
                  <div className="flex flex-col-reverse gap-2 border-t border-[var(--color-border)] pt-3 sm:flex-row sm:items-center sm:justify-between">
                    <button
                      type="button"
                      onClick={() => removePackage(index)}
                      className="h-11 rounded-xl px-3 text-xs font-semibold text-[var(--color-danger)] hover:bg-[var(--color-danger-light)] sm:h-10"
                    >
                      Remove package
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenIndex(null)}
                      className="h-11 rounded-xl bg-[var(--color-primary)] px-4 text-xs font-semibold text-white sm:h-10"
                    >
                      Close package
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}

      <button
        type="button"
        onClick={addPackage}
        className="h-11 w-full rounded-xl border border-dashed border-[var(--color-border)] px-3 text-sm font-semibold text-[var(--color-text-muted)] hover:bg-[var(--color-bg)]"
      >
        + Add package
      </button>
    </div>
  );
}

function StringListEditor({ items, onChange, addLabel, placeholder }) {
  function updateItem(idx, value) {
    const next = items.slice();
    next[idx] = value;
    onChange(next);
  }
  function removeItem(idx) {
    onChange(items.filter((_, i) => i !== idx));
  }
  function addItem() {
    onChange([...items, ""]);
  }

  return (
    <div className="space-y-2">
      {items.map((val, idx) => (
        <div key={idx} className="flex items-center gap-2">
          <input
            className={`${inputClass} min-w-0 flex-1`}
            value={val}
            placeholder={placeholder}
            onChange={(e) => updateItem(idx, e.target.value)}
          />
          <button
            type="button"
            onClick={() => removeItem(idx)}
            aria-label={`Remove entry ${idx + 1}`}
            title="Remove"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-danger-light)] hover:text-[var(--color-danger)]"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={addItem}
        className="h-11 w-full rounded-xl border border-dashed border-[var(--color-border)] px-3 text-sm font-semibold text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg)] hover:text-[var(--color-text)]"
      >
        + {addLabel}
      </button>
    </div>
  );
}

function GeneralTab({ config, onSaved, onError }) {
  const ui = getBusinessTerminology(config);
  const [form, setForm] = useState({
    clinicName: config.clinicName,
    businessDescription: config.businessDescription || "",
    aiAssistantName: config.aiAssistantName,
    introMessage: config.introMessage,
    tone: config.tone,
  });
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    if (!form.clinicName.trim() || !form.businessDescription.trim() || !form.aiAssistantName.trim() || !form.introMessage.trim()) {
      onError(`${ui.businessNameLabel}, business description, assistant name, and intro message can't be empty.`);
      return;
    }
    setSaving(true);
    try {
      const updated = await api.updateConfig(form);
      onSaved(updated);
    } catch (err) {
      onError(err.message || "Couldn't save these settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <SectionHeading
        title="General"
        description={`Basic identity and context the AI uses to talk about the ${ui.businessNoun}.`}
      />
      <Field label={ui.businessNameLabel}>
        <input
          className={inputClass}
          value={form.clinicName}
          onChange={(e) => setForm({ ...form, clinicName: e.target.value })}
        />
      </Field>
      <Field label="Business description" hint="A short factual description of what the business does and serves.">
        <textarea
          rows={3}
          className={textareaClass}
          value={form.businessDescription}
          onChange={(e) => setForm({ ...form, businessDescription: e.target.value })}
        />
      </Field>
      <Field label="AI assistant name" hint="Gives the bot a friendly identity instead of just “AI”.">
        <input
          className={inputClass}
          value={form.aiAssistantName}
          onChange={(e) => setForm({ ...form, aiAssistantName: e.target.value })}
        />
      </Field>
      <Field
        label="Intro message"
        hint={`Sent automatically as the very first line to a brand-new ${ui.customerSingular} conversation — not written by the AI itself.`}
      >
        <textarea
          rows={2}
          className={textareaClass}
          value={form.introMessage}
          onChange={(e) => setForm({ ...form, introMessage: e.target.value })}
        />
      </Field>
      <Field label="Tone" hint="Short personality description, read by the AI as a style instruction.">
        <textarea
          rows={2}
          className={textareaClass}
          value={form.tone}
          onChange={(e) => setForm({ ...form, tone: e.target.value })}
        />
      </Field>
      <SaveButton saving={saving} onClick={handleSave} />
    </div>
  );
}

const BRANCH_FIELDS = [
  { key: "name", label: "Name" },
  { key: "address", label: "Address", type: "textarea", rows: 2 },
  { key: "phone", label: "Phone" },
  { key: "whatsapp", label: "WhatsApp link (optional)", placeholder: "https://wa.me/..." },
];

function BranchesTab({ config, onSaved, onError }) {
  const ui = getBusinessTerminology(config);
  const renovation = config.businessType === "home_renovation";
  const clinic = ["aesthetic_clinic", "tcm_clinic"].includes(config.businessType);
  const [items, setItems] = useState(() => (config.branches || []).map((b) => ({ ...b, whatsapp: b.whatsapp || "" })));
  const [serviceAreas, setServiceAreas] = useState(() => [...(config.serviceAreas || [])]);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    const cleaned = items
      .filter((b) => b.name.trim() || b.address.trim() || b.phone.trim() || b.whatsapp.trim())
      .map((b) => ({
        name: b.name.trim(),
        address: b.address.trim(),
        phone: b.phone.trim(),
        whatsapp: b.whatsapp.trim() || null,
      }));
    if (cleaned.some((b) => !b.name)) {
      onError(`Every ${ui.locationSingular} needs a name.`);
      return;
    }
    if (clinic && cleaned.some((b) => !b.address)) {
      onError("Every clinic branch needs an address.");
      return;
    }
    const cleanedAreas = cleanStrings(serviceAreas);
    setSaving(true);
    try {
      const updated = await api.updateConfig({
        branches: cleaned,
        ...(renovation ? { serviceAreas: cleanedAreas } : {}),
      });
      setItems(cleaned.map((b) => ({ ...b, whatsapp: b.whatsapp || "" })));
      if (renovation) setServiceAreas(cleanedAreas);
      onSaved(updated);
    } catch (err) {
      onError(err.message || `Couldn't save ${ui.locationPlural}.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <SectionHeading
        title={renovation ? "Locations & Service Areas" : ui.locationsLabel}
        description={renovation
          ? "Actual showrooms/branches stay separate from project service coverage, so Pipeline and staff assignment only use real business locations."
          : `Business locations the AI can share when a ${ui.customerSingular} asks where to go or which location to choose.`}
      />
      {renovation && <h3 className="mb-3 text-sm font-bold">Actual showrooms / branches</h3>}
      <RepeatableListEditor
        items={items}
        fields={BRANCH_FIELDS}
        onChange={setItems}
        emptyItem={{ name: "", address: "", phone: "", whatsapp: "" }}
        addLabel={`Add ${ui.locationSingular}`}
      />
      {renovation && (
        <div className="mt-7 border-t border-[var(--color-border)] pt-6">
          <h3 className="text-sm font-bold">Project service areas</h3>
          <p className="mb-3 mt-1 text-xs leading-5 text-[var(--color-text-muted)]">Areas where the business normally accepts renovation projects. These never become team/Pipeline branches.</p>
          <StringListEditor
            items={serviceAreas}
            onChange={setServiceAreas}
            addLabel="Add service area"
            placeholder="e.g. Klang Valley, PJ / Subang"
          />
        </div>
      )}
      <div className="mt-4">
        <SaveButton saving={saving} onClick={handleSave} />
      </div>
    </div>
  );
}

function HoursContactTab({ config, onSaved, onError }) {
  const weekdayLabels = [
    ["monday", "Monday"], ["tuesday", "Tuesday"], ["wednesday", "Wednesday"],
    ["thursday", "Thursday"], ["friday", "Friday"], ["saturday", "Saturday"],
    ["sunday", "Sunday"],
  ];
  const [form, setForm] = useState({
    hours: { ...config.hours },
    contact: { ...config.contact },
  });
  const [saving, setSaving] = useState(false);

  function setHours(key, value) {
    setForm((prev) => ({ ...prev, hours: { ...prev.hours, [key]: value } }));
  }
  function setContact(key, value) {
    setForm((prev) => ({ ...prev, contact: { ...prev.contact, [key]: value } }));
  }
  function setWeeklyDay(day, nextValue) {
    setForm((prev) => ({
      ...prev, hours: {
        ...prev.hours, weekly: { ...prev.hours.weekly, [day]: nextValue },
      },
    }));
  }
  const weekly = form.hours.weekly && typeof form.hours.weekly === "object" &&
    !Array.isArray(form.hours.weekly) ? form.hours.weekly : null;

  async function handleSave() {
    if (!form.hours.general.trim()) {
      onError("Opening hours can't be empty.");
      return;
    }
    if (weekly) {
      const minute = (value) => {
        if (!/^\d{1,2}:\d{2}$/.test(value || "")) return null;
        const [hour, minutes] = value.split(":").map(Number);
        return hour < 24 && minutes < 60 ? hour * 60 + minutes : null;
      };
      for (const [day, label] of weekdayLabels) {
        const slot = weekly[day];
        if (slot == null) continue;
        const start = minute(slot.open);
        const end = minute(slot.close);
        if (start === null || end === null || start >= end) {
          onError(label + ": please enter valid opening and closing times.");
          return;
        }
      }
    }
    if (!isValidWhatsapp(form.contact.whatsapp)) {
      onError("Enter a valid WhatsApp number or WhatsApp link.");
      return;
    }
    setSaving(true);
    try {
      const updated = await api.updateConfig(form);
      onSaved(updated);
    } catch (err) {
      onError(err.message || "Couldn't save hours & contact info.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <SectionHeading title="Hours & Contact" description="Opening hours and social/contact links the AI can share." />
      <Field label="Opening hours">
        <input className={inputClass} value={form.hours.general}
          readOnly={Boolean(weekly)}
          onChange={(e) => setHours("general", e.target.value)} />
      </Field>
      <Field label="Closed days / note">
        <input className={inputClass} value={form.hours.closed}
          readOnly={Boolean(weekly)}
          onChange={(e) => setHours("closed", e.target.value)} />
      </Field>
      {weekly && (
        <div className="mb-5 rounded-xl border border-slate-200 p-4">
          <div className="mb-2 text-sm font-semibold">Weekly appointment hours</div>
          <p className="mb-3 text-xs text-slate-500">
            These hours control which days the AI can offer for appointments.
            The weekly schedule is the source of truth. On save, the descriptions
            above are regenerated automatically from these times. Changes apply
            to both WhatsApp numbers and social channels.
          </p>
          <div className="space-y-2">
            {weekdayLabels.map(([day, label]) => {
              const value = weekly[day];
              const closed = value == null || value.closed === true;
              return (
                <div key={day} className="flex flex-wrap items-center gap-3 text-sm">
                  <label className="flex w-28 items-center gap-2">
                    <input type="checkbox" checked={!closed}
                      onChange={(e) => setWeeklyDay(day,
                        e.target.checked ? { open: "10:00", close: "18:00" } : null)} />
                    {label}
                  </label>
                  {!closed ? (
                    <>
                      <input type="time" className={inputClass}
                        aria-label={label + " opens"} value={value.open || ""}
                        onChange={(e) => setWeeklyDay(day, { ...value, open: e.target.value })} />
                      <span>to</span>
                      <input type="time" className={inputClass}
                        aria-label={label + " closes"} value={value.close || ""}
                        onChange={(e) => setWeeklyDay(day, { ...value, close: e.target.value })} />
                    </>
                  ) : <span className="text-slate-500">Closed</span>}
                </div>
              );
            })}
          </div>
        </div>
      )}
      <Field label="Main WhatsApp number" hint="Phone number or wa.me / WhatsApp link.">
        <input className={inputClass} value={form.contact.whatsapp} onChange={(e) => setContact("whatsapp", e.target.value)} />
      </Field>
      <Field label="Instagram" hint="Username or profile URL.">
        <input className={inputClass} value={form.contact.instagram} onChange={(e) => setContact("instagram", e.target.value)} />
      </Field>
      <Field label="Facebook" hint="Page name or URL.">
        <input className={inputClass} value={form.contact.facebook} onChange={(e) => setContact("facebook", e.target.value)} />
      </Field>
      <Field label="TikTok" hint="Username or profile URL.">
        <input className={inputClass} value={form.contact.tiktok} onChange={(e) => setContact("tiktok", e.target.value)} />
      </Field>
      <SaveButton saving={saving} onClick={handleSave} />
    </div>
  );
}

function ServicesTab({ config, onSaved, onError }) {
  const ui = getBusinessTerminology(config);
  const serviceFields = [
    { key: "name", label: `${capitalize(ui.serviceSingular)} name` },
    { key: "description", label: "Description", type: "textarea", rows: 3 },
    { key: "priceRange", label: "Price" },
    { key: "duration", label: config.businessType === "home_renovation" ? "Typical timeline / note" : "Duration" },
  ];
  const [items, setItems] = useState(() => config.services || []);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    const cleaned = items
      .filter((s) => s.name.trim() || s.description.trim() || s.priceRange.trim() || s.duration.trim())
      .map((s) => ({
        name: s.name.trim(),
        description: s.description.trim(),
        priceRange: s.priceRange.trim(),
        duration: s.duration.trim(),
      }));
    if (cleaned.some((s) => !s.name)) {
      onError(`Every ${ui.serviceSingular} needs a name.`);
      return;
    }
    setSaving(true);
    try {
      const updated = await api.updateConfig({ services: cleaned });
      setItems(cleaned);
      onSaved(updated);
    } catch (err) {
      onError(err.message || `Couldn't save ${ui.servicePlural}.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <SectionHeading
        title={ui.servicesLabel}
        description={`Keep this list accurate — the AI will only quote what's listed here, so it won't invent prices or ${ui.servicePlural}.`}
      />
      <RepeatableListEditor
        items={items}
        fields={serviceFields}
        onChange={setItems}
        emptyItem={{ name: "", description: "", priceRange: "", duration: "" }}
        addLabel={`Add ${ui.serviceSingular}`}
      />
      <div className="mt-4">
        <SaveButton saving={saving} onClick={handleSave} />
      </div>
    </div>
  );
}

function AliasesTab({ config, onSaved, onError }) {
  const serviceNames = (config.services || []).map((service) => service.name).filter(Boolean);
  const [items, setItems] = useState(() => config.serviceAliases || []);
  const [saving, setSaving] = useState(false);
  const [bulkService, setBulkService] = useState(() => serviceNames.length === 1 ? serviceNames[0] : "");
  const [bulkText, setBulkText] = useState("");
  const [bulkMessage, setBulkMessage] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const bulkInputRef = useRef(null);

  function normalizeAlias(value) {
    return String(value || "").trim().toLowerCase();
  }

  function parseBulkTerms(value) {
    const seen = new Set();
    return String(value || "")
      .split(/[\n,，;；\t]+/u)
      .map((term) => term.trim())
      .filter((term) => {
        if (!term) return false;
        const key = normalizeAlias(term);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  function addBulkTerms() {
    setBulkMessage(null);
    if (!bulkService) {
      setBulkMessage({ type: "error", text: "Choose the service these terms should map to." });
      return;
    }

    const terms = parseBulkTerms(bulkText);
    if (terms.length === 0) {
      setBulkMessage({ type: "error", text: "Paste or type at least one customer term first." });
      return;
    }

    const existingByAlias = new Map();
    for (const item of items) {
      const key = normalizeAlias(item.alias);
      if (key && !existingByAlias.has(key)) {
        existingByAlias.set(key, item.officialService);
      }
    }

    const conflicts = terms.filter((term) => {
      const existingService = existingByAlias.get(normalizeAlias(term));
      return existingService && existingService.toLowerCase() !== bulkService.toLowerCase();
    });
    if (conflicts.length > 0) {
      const first = conflicts[0];
      const existingService = existingByAlias.get(normalizeAlias(first));
      setBulkMessage({
        type: "error",
        text: `“${first}” is already mapped to “${existingService}”. Remove it there first if you want to remap it.`,
      });
      return;
    }

    const additions = terms
      .filter((term) => !existingByAlias.has(normalizeAlias(term)))
      .map((alias) => ({ alias, officialService: bulkService }));
    const skipped = terms.length - additions.length;

    if (additions.length > 0) {
      setItems((current) => [...current, ...additions]);
      setBulkText("");
    }

    if (additions.length > 0 && skipped > 0) {
      setBulkMessage({
        type: "success",
        text: `Added ${additions.length} term${additions.length === 1 ? "" : "s"} to ${bulkService}. Skipped ${skipped} already-added duplicate${skipped === 1 ? "" : "s"}.`,
      });
    } else if (additions.length > 0) {
      setBulkMessage({
        type: "success",
        text: `Added ${additions.length} term${additions.length === 1 ? "" : "s"} to ${bulkService}.`,
      });
    } else {
      setBulkMessage({
        type: "success",
        text: "Those terms are already added to this service.",
      });
    }
  }

  function removeTerm(alias, officialService) {
    setItems((current) =>
      current.filter(
        (item) =>
          !(item.alias === alias && item.officialService === officialService)
      )
    );
  }

  function addMoreForService(service) {
    setBulkService(service);
    setBulkMessage(null);
    bulkInputRef.current?.focus();
    bulkInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function handleSave() {
    const prepared = items
      .filter((a) => String(a.alias || "").trim() || String(a.officialService || "").trim())
      .map((a) => ({
        alias: String(a.alias || "").trim(),
        officialService: String(a.officialService || "").trim(),
      }));

    const seenMappings = new Set();
    const cleaned = prepared.filter((item) => {
      const key = `${normalizeAlias(item.alias)}::${item.officialService.toLowerCase()}`;
      if (seenMappings.has(key)) return false;
      seenMappings.add(key);
      return true;
    });

    if (cleaned.some((a) => !a.alias || !a.officialService)) {
      onError("Every service term needs both the customer wording and the service it maps to.");
      return;
    }

    const canonical = new Set(serviceNames.map((name) => name.toLowerCase()));
    if (cleaned.some((a) => !canonical.has(a.officialService.toLowerCase()))) {
      onError("Every service term must map to a service currently configured.");
      return;
    }

    const owners = new Map();
    for (const item of cleaned) {
      const key = normalizeAlias(item.alias);
      const previous = owners.get(key);
      if (previous && previous.toLowerCase() !== item.officialService.toLowerCase()) {
        onError(`“${item.alias}” is mapped to more than one service. Keep only one mapping before saving.`);
        return;
      }
      owners.set(key, item.officialService);
    }

    setSaving(true);
    try {
      const updated = await api.updateConfig({ serviceAliases: cleaned });
      setItems(cleaned);
      onSaved(updated);
    } catch (err) {
      onError(err.message || "Couldn't save service terms.");
    } finally {
      setSaving(false);
    }
  }

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const groupedServices = serviceNames
    .map((service) => {
      const serviceMatchesSearch = service.toLowerCase().includes(normalizedSearch);
      const serviceItems = items.filter((item) => item.officialService === service);
      const visibleItems = normalizedSearch
        ? serviceItems.filter(
            (item) =>
              serviceMatchesSearch ||
              String(item.alias || "").toLowerCase().includes(normalizedSearch)
          )
        : serviceItems;
      return {
        service,
        allItems: serviceItems,
        visibleItems,
        visible: !normalizedSearch || serviceMatchesSearch || visibleItems.length > 0,
      };
    })
    .filter((group) => group.visible);

  const orphanedItems = items.filter(
    (item) => !serviceNames.includes(item.officialService)
  );
  const totalTerms = items.length;
  const mappedServices = new Set(items.map((item) => item.officialService).filter(Boolean)).size;

  return (
    <div>
      <SectionHeading
        title="Service Terms"
        description="Teach the AI the different names and shorthand customers use for each configured service."
      />

      {serviceNames.length === 0 ? (
        <p className="rounded-xl bg-[var(--color-accent-light)] p-3 text-xs">
          Add at least one service before creating customer terms.
        </p>
      ) : (
        <>
          <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4 sm:p-5">
            <div className="mb-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold sm:text-base">Quick add terms</h3>
                  <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                    Choose one service, then paste many customer terms at once.
                  </p>
                </div>
                <span className="rounded-full bg-[var(--color-surface)] px-2.5 py-1 text-[10px] font-semibold text-[var(--color-text-muted)]">
                  Comma or new line
                </span>
              </div>
            </div>

            <div className="grid gap-3">
              <div>
                <label className={labelClass}>Maps to service</label>
                <select
                  aria-label="Maps to service"
                  className={inputClass}
                  value={bulkService}
                  onChange={(event) => {
                    setBulkService(event.target.value);
                    setBulkMessage(null);
                  }}
                >
                  <option value="">Choose a configured service</option>
                  {serviceNames.map((service) => (
                    <option key={service} value={service}>{service}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelClass}>Customer terms</label>
                <textarea
                  ref={bulkInputRef}
                  rows={4}
                  className={textareaClass}
                  value={bulkText}
                  placeholder={"Example:\n骨盆\n骨盘\n骨盆调整\npelvic adjustment"}
                  onChange={(event) => {
                    setBulkText(event.target.value);
                    setBulkMessage(null);
                  }}
                />
                <p className="mt-1.5 text-[11px] leading-5 text-[var(--color-text-muted)]">
                  Paste from Excel/Sheets or type terms separated by commas, semicolons, or new lines. Use names and shorthand customers actually type—not symptoms such as 小腹凸 or 腰酸.
                </p>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <button
                  type="button"
                  onClick={addBulkTerms}
                  className="h-11 rounded-xl bg-[var(--color-primary)] px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--color-primary-hover)]"
                >
                  Add terms
                </button>
                {bulkText.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setBulkText("");
                      setBulkMessage(null);
                    }}
                    className="h-11 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 text-sm font-semibold text-[var(--color-text-muted)]"
                  >
                    Clear
                  </button>
                )}
              </div>

              {bulkMessage && (
                <div
                  className={`rounded-xl px-3.5 py-3 text-xs leading-5 ${
                    bulkMessage.type === "error"
                      ? "bg-[var(--color-danger-light)] text-[var(--color-danger)]"
                      : "bg-[var(--color-primary-light)] text-[var(--color-primary)]"
                  }`}
                >
                  {bulkMessage.text}
                </div>
              )}
            </div>
          </div>

          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h3 className="text-sm font-bold sm:text-base">Existing terms</h3>
              <p className="mt-1 text-xs text-[var(--color-text-muted)]">
                {totalTerms} term{totalTerms === 1 ? "" : "s"} across {mappedServices} service{mappedServices === 1 ? "" : "s"}.
              </p>
            </div>
            <div className="w-full sm:max-w-xs">
              <label className={labelClass}>Search</label>
              <input
                type="search"
                className={inputClass}
                value={searchTerm}
                placeholder="Search service or term"
                onChange={(event) => setSearchTerm(event.target.value)}
              />
            </div>
          </div>

          <div className="mt-3 space-y-3">
            {groupedServices.map(({ service, allItems, visibleItems }) => (
              <div
                key={service}
                className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3.5 sm:p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-bold">{service}</p>
                      <span className="rounded-full bg-[var(--color-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--color-text-muted)]">
                        {allItems.length} term{allItems.length === 1 ? "" : "s"}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => addMoreForService(service)}
                    className="h-9 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-xs font-semibold"
                  >
                    + Add terms
                  </button>
                </div>

                {visibleItems.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {visibleItems.map((item, index) => (
                      <span
                        key={`${item.alias}-${index}`}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs"
                      >
                        <span className="max-w-[15rem] truncate sm:max-w-[22rem]">{item.alias}</span>
                        <button
                          type="button"
                          onClick={() => removeTerm(item.alias, item.officialService)}
                          aria-label={`Remove ${item.alias}`}
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--color-text-muted)] hover:bg-[var(--color-danger-light)] hover:text-[var(--color-danger)]"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-[var(--color-text-muted)]">
                    {normalizedSearch ? "No matching terms in this service." : "No customer terms added yet."}
                  </p>
                )}
              </div>
            ))}

            {groupedServices.length === 0 && (
              <div className="rounded-2xl border border-dashed border-[var(--color-border)] p-5 text-center text-xs text-[var(--color-text-muted)]">
                No service terms match “{searchTerm}”.
              </div>
            )}

            {orphanedItems.length > 0 && !normalizedSearch && (
              <div className="rounded-2xl border border-[var(--color-danger)]/30 bg-[var(--color-danger-light)] p-4">
                <p className="text-sm font-bold text-[var(--color-danger)]">Needs attention</p>
                <p className="mt-1 text-xs leading-5 text-[var(--color-danger)]">
                  These terms point to services that no longer exist. Remove them or recreate the missing service before saving.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {orphanedItems.map((item, index) => (
                    <span
                      key={`${item.alias}-orphan-${index}`}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-surface)] px-2.5 py-1.5 text-xs"
                    >
                      <span>{item.alias} → {item.officialService}</span>
                      <button
                        type="button"
                        onClick={() => removeTerm(item.alias, item.officialService)}
                        aria-label={`Remove ${item.alias}`}
                        className="text-[var(--color-danger)]"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="mt-5">
            <SaveButton saving={saving} onClick={handleSave} />
          </div>
        </>
      )}
    </div>
  );
}

const FAQ_FIELDS = [
  { key: "q", label: "Question" },
  { key: "a", label: "Answer", type: "textarea", rows: 3 },
];

function FaqsTab({ config, onSaved, onError }) {
  const [items, setItems] = useState(() => config.faqs || []);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    const cleaned = items
      .filter((f) => f.q.trim() || f.a.trim())
      .map((f) => ({ q: f.q.trim(), a: f.a.trim() }));
    if (cleaned.some((f) => !f.q || !f.a)) {
      onError("Every FAQ needs both a question and an answer.");
      return;
    }
    setSaving(true);
    try {
      const updated = await api.updateConfig({ faqs: cleaned });
      setItems(cleaned);
      onSaved(updated);
    } catch (err) {
      onError(err.message || "Couldn't save FAQs.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <SectionHeading title="FAQs" description="Common questions customers ask — the AI leans on these before improvising." />
      <RepeatableListEditor
        items={items}
        fields={FAQ_FIELDS}
        onChange={setItems}
        emptyItem={{ q: "", a: "" }}
        addLabel="Add FAQ"
      />
      <div className="mt-4">
        <SaveButton saving={saving} onClick={handleSave} />
      </div>
    </div>
  );
}

// Non-blocking reviewer reminder for clinic-authored promotion copy. This
// detects obvious unsupported absolute claims; it does not inspect artwork
// pixels and does not veto Save or automatic delivery.
function promotionCopyMayNeedReview(promotion) {
  const parts = (entry) => [
    entry?.caption, entry?.followUpMessage,
    ...Object.values(entry?.mediaTranslations || {}).map(value =>
      typeof value === "string" ? value : value?.caption),
    ...Object.values(entry?.followUpTranslations || {}).map(value =>
      typeof value === "string" ? value : value?.message),
  ];
  const copy = [ ...parts(promotion),
    ...(promotion?.packages || []).flatMap(parts) ].filter(Boolean).join("\n");
  return /(?:90\s*%[^\n。.!?]{0,80}(?:collagen|胶原蛋白|膠原蛋白)|(?:collagen|胶原蛋白|膠原蛋白)[^\n。.!?]{0,80}90\s*%|无副作用|無副作用|no\s+side\s+effects|完全(?:无痛|無痛)|(?:保证|保證|guaranteed)\s*(?:无痛|無痛|效果|result|outcome))/iu
    .test(copy);
}

function PromotionsTab({ config, onSaved, onError }) {
  const [trustAdminConfiguredContent, setTrustAdminConfiguredContent] = useState(
    config.trustAdminConfiguredContent === true
  );
  const serviceNames = (config.services || []).map((service) => service.name).filter(Boolean);
  const [items, setItems] = useState(() =>
    (config.promotions || []).map((p) => ({
      ...p,
      _offerType: Array.isArray(p.packages) && p.packages.length > 0 ? "packages" : "single",
      linkedService: p.linkedService || "",
      sendOnPriceQuery: p.sendOnPriceQuery === true,
      automaticMediaHold: p.automaticMediaHold === true,
      packages: Array.isArray(p.packages)
        ? p.packages.map((item) => ({
            ...item,
            name: item.name || "",
            title: item.title || "",
            aliases: Array.isArray(item.aliases) ? [...item.aliases] : [],
            imageUrl: item.imageUrl || "",
            caption: item.caption || "",
            mediaTranslations: { ...(item.mediaTranslations || {}) },
            followUpMessage: item.followUpMessage || "",
            followUpImageUrl: item.followUpImageUrl || "",
            followUpTranslations: { ...(item.followUpTranslations || {}) },
          }))
        : [],
      imageUrl: p.imageUrl || "",
      caption: p.caption || "",
      mediaTranslations: { ...(p.mediaTranslations || {}) },
      followUpMessage: p.followUpMessage || "",
      followUpImageUrl: p.followUpImageUrl || "",
      followUpTranslations: { ...(p.followUpTranslations || {}) },
      validFrom: p.validFrom || "",
      validUntil: p.validUntil || "",
    }))
  );
  const [openIndex, setOpenIndex] = useState(null);
  const [saving, setSaving] = useState(false);

  function updateItem(index, patch) {
    const next = items.slice();
    next[index] = { ...next[index], ...patch };
    setItems(next);
  }

  function addPromotion() {
    const service = serviceNames.length === 1 ? serviceNames[0] : "";
    const next = [
      ...items,
      {
        name: service ? `${service} Promotion` : "",
        linkedService: service,
        sendOnPriceQuery: true,
        automaticMediaHold: false,
        _offerType: "single",
        packages: [],
        imageUrl: "",
        caption: "",
        mediaTranslations: {},
        followUpMessage: "",
        followUpImageUrl: "",
        followUpTranslations: {},
        validFrom: "",
        validUntil: "",
      },
    ];
    setItems(next);
    setOpenIndex(next.length - 1);
  }

  function removePromotion(index) {
    setItems(items.filter((_, itemIndex) => itemIndex !== index));
    setOpenIndex((current) => {
      if (current === index) return null;
      if (current != null && current > index) return current - 1;
      return current;
    });
  }

  function selectService(index, service) {
    const current = items[index];
    const autoName = !current.name?.trim() || current.name === `${current.linkedService} Promotion`;
    updateItem(index, {
      linkedService: service,
      ...(autoName ? { name: service ? `${service} Promotion` : "" } : {}),
    });
  }

  function hasPackageContent(promotion) {
    return Array.isArray(promotion?.packages) && promotion.packages.some((item) =>
      String(item?.name || "").trim() ||
      String(item?.title || "").trim() ||
      String(item?.imageUrl || "").trim() ||
      String(item?.caption || "").trim() ||
      hasMediaTranslation(item?.mediaTranslations) ||
      String(item?.followUpMessage || "").trim() ||
      String(item?.followUpImageUrl || "").trim() ||
      hasPromotionFollowUpTranslation(item?.followUpTranslations) ||
      (Array.isArray(item?.aliases) && item.aliases.some((alias) => String(alias || "").trim()))
    );
  }

  function hasSingleOfferContent(promotion) {
    return Boolean(
      String(promotion?.imageUrl || "").trim() ||
      String(promotion?.caption || "").trim() ||
      hasMediaTranslation(promotion?.mediaTranslations) ||
      String(promotion?.followUpMessage || "").trim() ||
      String(promotion?.followUpImageUrl || "").trim() ||
      hasPromotionFollowUpTranslation(promotion?.followUpTranslations)
    );
  }

  function changeOfferType(index, nextType) {
    const current = items[index];
    if (!current || current._offerType === nextType) return;

    let warning = "";
    if (nextType === "single" && hasPackageContent(current)) {
      const packageCount = current.packages.filter((item) =>
        String(item?.name || "").trim() ||
        String(item?.title || "").trim() ||
        String(item?.imageUrl || "").trim() ||
        String(item?.caption || "").trim() ||
        hasMediaTranslation(item?.mediaTranslations) ||
        String(item?.followUpMessage || "").trim() ||
        String(item?.followUpImageUrl || "").trim() ||
        hasPromotionFollowUpTranslation(item?.followUpTranslations) ||
        (Array.isArray(item?.aliases) && item.aliases.some((alias) => String(alias || "").trim()))
      ).length;
      warning = `Changing to Single offer will remove ${packageCount} package option${packageCount === 1 ? "" : "s"} when you save. Continue?`;
    } else if (nextType === "packages" && hasSingleOfferContent(current)) {
      warning = "Changing to Multiple packages will remove the current single-offer image, caption, first follow-up offer, and first follow-up graphic when you save. Any language-specific media will also be removed. Continue?";
    }

    if (warning && !window.confirm(warning)) return;
    updateItem(index, { _offerType: nextType });
  }

  async function handleSave() {
    const emptyPackagePromotion = items.find(
      (promotion) =>
        promotion._offerType === "packages" &&
        !hasPackageContent(promotion)
    );
    if (emptyPackagePromotion) {
      onError("Add at least one package, or switch this promotion to Single offer.");
      return;
    }

    const cleaned = items
      .filter((p) =>
        p.name.trim() ||
        p.linkedService.trim() ||
        p.imageUrl.trim() ||
        p.caption.trim() ||
        hasMediaTranslation(p.mediaTranslations) ||
        String(p.followUpMessage || "").trim() ||
        String(p.followUpImageUrl || "").trim() ||
        hasPromotionFollowUpTranslation(p.followUpTranslations) ||
        (Array.isArray(p.packages) && p.packages.length > 0) ||
        p.validFrom ||
        p.validUntil
      )
      .map((p) => {
        const packageMode = p._offerType === "packages";
        return {
          name: p.name.trim(),
          linkedService: p.linkedService.trim(),
          sendOnPriceQuery: p.sendOnPriceQuery === true,
          ...(p.automaticMediaHold === true ? { automaticMediaHold: true } : {}),
          packages: packageMode
            ? (Array.isArray(p.packages) ? p.packages : [])
                .filter((item) =>
                  String(item?.name || "").trim() ||
                  String(item?.title || "").trim() ||
                  String(item?.imageUrl || "").trim() ||
                  String(item?.caption || "").trim() ||
                  hasMediaTranslation(item?.mediaTranslations) ||
                  String(item?.followUpMessage || "").trim() ||
                  String(item?.followUpImageUrl || "").trim() ||
                  hasPromotionFollowUpTranslation(item?.followUpTranslations) ||
                  (Array.isArray(item?.aliases) && item.aliases.some((alias) => String(alias || "").trim()))
                )
                .map((item) => ({
                  name: String(item.name || "").trim(),
                  title: String(item.title || "").trim(),
                  aliases: cleanStrings(item.aliases || []),
                  imageUrl: String(item.imageUrl || "").trim(),
                  caption: String(item.caption || "").trim(),
                  ...(item.automaticMediaHold === true ? { automaticMediaHold: true } : {}),
                  ...(item.pricing ? { pricing: item.pricing } : {}),
                  ...(Object.keys(cleanMediaTranslations(item.mediaTranslations)).length
                    ? { mediaTranslations: cleanMediaTranslations(item.mediaTranslations) }
                    : {}),
                  ...(String(item.followUpMessage || "").trim()
                    ? { followUpMessage: String(item.followUpMessage || "").trim() }
                    : {}),
                  ...(String(item.followUpImageUrl || "").trim()
                    ? { followUpImageUrl: String(item.followUpImageUrl || "").trim() }
                    : {}),
                  ...(Object.keys(cleanPromotionFollowUpTranslations(item.followUpTranslations)).length
                    ? { followUpTranslations: cleanPromotionFollowUpTranslations(item.followUpTranslations) }
                    : {}),
                }))
            : [],
          imageUrl: packageMode ? "" : p.imageUrl.trim(),
          caption: packageMode ? "" : p.caption.trim(),
          ...(!packageMode && p.pricing ? { pricing: p.pricing } : {}),
          ...(!packageMode && Object.keys(cleanMediaTranslations(p.mediaTranslations)).length
            ? { mediaTranslations: cleanMediaTranslations(p.mediaTranslations) }
            : {}),
          ...(!packageMode && String(p.followUpMessage || "").trim()
            ? { followUpMessage: String(p.followUpMessage || "").trim() }
            : {}),
          ...(!packageMode && String(p.followUpImageUrl || "").trim()
            ? { followUpImageUrl: String(p.followUpImageUrl || "").trim() }
            : {}),
          ...(!packageMode && Object.keys(cleanPromotionFollowUpTranslations(p.followUpTranslations)).length
            ? { followUpTranslations: cleanPromotionFollowUpTranslations(p.followUpTranslations) }
            : {}),
          validFrom: p.validFrom.trim() || null,
          validUntil: p.validUntil.trim() || null,
        };
      });

    if (cleaned.some((p) => !p.name)) {
      onError("Every promotion needs a name.");
      return;
    }

    const canonicalServices = new Set(serviceNames.map((name) => name.toLowerCase()));
    for (const promotion of cleaned) {
      const followUpItems = [promotion, ...(promotion.packages || [])];
      const orphanFollowUpGraphic = followUpItems.find(
        (item) =>
          String(item?.followUpImageUrl || "").trim() &&
          !String(item?.followUpMessage || "").trim() &&
          !hasPromotionFollowUpTranslation(item?.followUpTranslations)
      );
      if (orphanFollowUpGraphic) {
        onError("Add a First follow-up offer before attaching a First follow-up graphic.");
        return;
      }
      if (promotion.sendOnPriceQuery) {
        if (!promotion.linkedService || !canonicalServices.has(promotion.linkedService.toLowerCase())) {
          onError("Automatic promotions must link to a configured service.");
          return;
        }
        if (promotion.packages.length > 0) {
          if (promotion.packages.some((item) => !item.name || !item.imageUrl || !item.caption)) {
            onError("Every package needs a name, image, and caption.");
            return;
          }
        } else if (!promotion.imageUrl || !promotion.caption) {
          onError("Add an image and caption for this offer.");
          return;
        }
      }
      if (!isIsoDate(promotion.validFrom) || !isIsoDate(promotion.validUntil)) {
        onError("Promotion dates must be valid dates.");
        return;
      }
      if (promotion.validFrom && promotion.validUntil && promotion.validUntil < promotion.validFrom) {
        onError(`The end date for ${promotion.name} cannot be before its start date.`);
        return;
      }
    }

    setSaving(true);
    try {
      const updated = await api.updateConfig({ promotions: cleaned, trustAdminConfiguredContent });
      setItems(cleaned.map((p) => ({
        ...p,
        _offerType: p.packages.length > 0 ? "packages" : "single",
        validFrom: p.validFrom || "",
        validUntil: p.validUntil || "",
      })));
      setOpenIndex(null);
      onSaved(updated);
    } catch (err) {
      onError(err.message || "Couldn't save promotions.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <SectionHeading
        title="Promotions"
        description="Create the offers your AI can share when customers ask about prices or packages."
      />
      {serviceNames.length === 0 && (
        <p className="mb-4 rounded-xl bg-[var(--color-accent-light)] p-3 text-xs">
          Add at least one service before creating a promotion.
        </p>
      )}

      <label className="mb-4 flex items-start gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-sm">
        <input type="checkbox" className="mt-1"
          checked={trustAdminConfiguredContent}
          onChange={(event) => setTrustAdminConfiguredContent(event.target.checked)} />
        <span>
          <span className="block font-semibold">Trust clinic-configured promotional and follow-up content</span>
          <span className="mt-1 block text-xs leading-5 text-[var(--color-text-muted)]">
            Clinic-specific choice. When enabled, clinic-authored captions, fixed follow-ups and approved voice notes are not blocked for clinical wording. AI-generated messages, price verification, manual Pause, opt-outs and provider restrictions remain protected. Review your artwork and factual claims before enabling.
          </span>
        </span>
      </label>

      <div className="space-y-3">
        {items.map((item, index) => {
          const expanded = openIndex === index;
          const packageMode = item._offerType === "packages";
          const displayName = item.name || item.linkedService || "New promotion";
          const needsCopyReview = promotionCopyMayNeedReview(item);
          const offerSummary = packageMode
            ? `${item.packages.length} package${item.packages.length === 1 ? "" : "s"}`
            : "Single offer";
          const dateSummary = item.validFrom && item.validUntil
            ? `${formatPromotionDate(item.validFrom)} to ${formatPromotionDate(item.validUntil)}`
            : item.validFrom
              ? `From ${formatPromotionDate(item.validFrom)}`
              : item.validUntil
                ? `Until ${formatPromotionDate(item.validUntil)}`
                : "No date limit";

          return (
            <div key={index} className="overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]">
              <div className="grid gap-3 p-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:p-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold sm:text-base">{displayName}</p>
                  {needsCopyReview && (
                    <p role="status" className="mt-2 rounded-lg border border-[var(--color-border)] px-2.5 py-2 text-xs leading-5 text-[var(--color-text-muted)]">
                      Review possible unsupported clinical or numerical claims in this promotion and its translations. This is an advisory only and does not block saving or sending when clinic trust is enabled. Artwork pixels are not scanned.
                    </p>
                  )}
                  {(item.automaticMediaHold === true || item.packages?.some(p => p.automaticMediaHold === true)) && (
                    <p className="mt-1.5 text-xs font-medium text-[var(--color-text-muted)]">Manually paused — automatic media and promotional follow-ups are disabled.</p>
                  )}

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {item.linkedService && (
                      <span className="max-w-full truncate rounded-full bg-[var(--color-primary-light)] px-2 py-0.5 text-[10px] font-semibold text-[var(--color-primary)]">
                        {item.linkedService}
                      </span>
                    )}
                    <span className="rounded-full bg-[var(--color-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--color-text-muted)]">
                      {offerSummary}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${item.sendOnPriceQuery ? "bg-[var(--color-primary-light)] text-[var(--color-primary)]" : "bg-[var(--color-bg)] text-[var(--color-text-muted)]"}`}>
                      {item.sendOnPriceQuery ? "Auto-send on" : "Auto-send off"}
                    </span>
                    <span className="rounded-full bg-[var(--color-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-text-muted)]">
                      {dateSummary}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setOpenIndex(expanded ? null : index)}
                  className="h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-xs font-semibold sm:h-10 sm:w-auto sm:shrink-0"
                >
                  {expanded ? "Close editor" : "Edit promotion"}
                </button>
              </div>

              {expanded && (
                <div className="border-t border-[var(--color-border)] bg-[var(--color-bg)] p-3 sm:p-4">
                  <div className="grid gap-4 sm:gap-5">
                    <div>
                      <label className={labelClass}>Service</label>
                      <select
                        className={inputClass}
                        value={item.linkedService}
                        onChange={(event) => selectService(index, event.target.value)}
                      >
                        <option value="">Choose the service</option>
                        {serviceNames.map((service) => <option key={service} value={service}>{service}</option>)}
                      </select>
                    </div>

                    <div>
                      <label className={labelClass}>Offer type</label>
                      <div className="grid grid-cols-2 gap-2 rounded-xl bg-[var(--color-surface)] p-1">
                        {[
                          ["single", "Single offer"],
                          ["packages", "Multiple packages"],
                        ].map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            aria-pressed={item._offerType === value}
                            onClick={() => changeOfferType(index, value)}
                            className={`min-h-11 rounded-lg px-3 text-xs font-semibold transition sm:min-h-10 ${item._offerType === value ? "bg-[var(--color-surface)] text-[var(--color-primary)] shadow-sm" : "text-[var(--color-text-muted)]"}`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className={labelClass}>Valid from <span className="font-normal">(optional)</span></label>
                        <input type="date" className={inputClass} value={item.validFrom} onChange={(e) => updateItem(index, { validFrom: e.target.value })} />
                      </div>
                      <div>
                        <label className={labelClass}>Valid until <span className="font-normal">(optional)</span></label>
                        <input type="date" className={inputClass} value={item.validUntil} onChange={(e) => updateItem(index, { validUntil: e.target.value })} />
                      </div>
                    </div>

                    <label className="flex min-h-12 items-start gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-3 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={item.sendOnPriceQuery === true}
                        onChange={(e) => updateItem(index, { sendOnPriceQuery: e.target.checked })}
                      />
                      <span>
                        <span className="block font-semibold">Send automatically on price/package enquiries</span>
                        <span className="mt-0.5 block text-xs leading-5 text-[var(--color-text-muted)]">
                          The AI only sends media when it can match this service and offer safely.
                        </span>
                      </span>
                    </label>

                    <label className="flex min-h-12 items-start gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-3 text-sm">
                      <input type="checkbox" className="mt-0.5"
                        checked={item.automaticMediaHold === true}
                        onChange={(e) => updateItem(index, { automaticMediaHold: e.target.checked })} />
                      <span>
                        <span className="block font-semibold">Pause automatic promotion graphics and promotion-based follow-ups</span>
                        <span className="mt-0.5 block text-xs leading-5 text-[var(--color-text-muted)]">
                          This switch is controlled by clinic staff. While checked, automatic pricing graphics, reminders and promotion-based follow-ups are paused. When unchecked, the chatbot follows this clinic's Trust content setting above; you are responsible for reviewing their accuracy and compliance. Customer eligibility, duplicate protection and provider rules still apply.
                        </span>
                      </span>
                    </label>

                    {packageMode ? (
                      <div>
                        <div className="mb-2 flex items-end justify-between gap-3">
                          <div>
                            <p className="text-sm font-bold">Packages</p>
                            <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">Each package can use a different image and caption.</p>
                          </div>
                        </div>
                        <PromotionPackagesEditor
                          items={item.packages}
                          onChange={(packages) => updateItem(index, { packages })}
                          onError={onError}
                        />
                        <p className="mt-3 rounded-xl bg-[var(--color-primary-light)]/45 px-3 py-2.5 text-[11px] leading-5 text-[var(--color-text-muted)]">
                          Package first follow-up offers require Tools → Automated follow-up to be on. They use the Follow-up 1 timing, and only one safely matched package offer can replace the normal Follow-up 1 message.
                        </p>
                      </div>
                    ) : (
                      <div className="grid gap-4">
                        <div>
                          <label className={labelClass}>Promotion image</label>
                          <ImageFieldEditor
                            value={item.imageUrl}
                            onChange={(imageUrl) => updateItem(index, { imageUrl })}
                            onError={onError}
                          />
                        </div>
                        <PromotionPriceFields pricing={item.pricing}
                          onChange={(pricing) => updateItem(index, { pricing })} />
                        <div>
                          <label className={labelClass}>Caption sent with the image</label>
                          <textarea
                            rows={3}
                            className={textareaClass}
                            value={item.caption}
                            onChange={(e) => updateItem(index, { caption: e.target.value })}
                          />
                        </div>
                        <MediaTranslationsEditor
                          title="English / BM / 中文 promotion versions"
                          value={item.mediaTranslations || {}}
                          onChange={(mediaTranslations) => updateItem(index, { mediaTranslations })}
                          onError={onError}
                        />
                        <div>
                          <label className={labelClass}>First follow-up offer</label>
                          <textarea
                            rows={2}
                            className={textareaClass}
                            value={item.followUpMessage || ""}
                            placeholder="Optional: sent on the first automated follow-up after a price/package enquiry"
                            onChange={(e) => updateItem(index, { followUpMessage: e.target.value })}
                          />
                          <p className="mt-1.5 text-[11px] leading-5 text-[var(--color-text-muted)]">
                            This stays hidden from the normal AI reply and is only eligible for the first automated follow-up while the promotion is active.
                          </p>
                        </div>
                        <div>
                          <label className={labelClass}>First follow-up graphic <span className="font-normal">(optional)</span></label>
                          <ImageFieldEditor
                            value={item.followUpImageUrl || ""}
                            onChange={(followUpImageUrl) => updateItem(index, { followUpImageUrl })}
                            onError={onError}
                          />
                          <p className="mt-1.5 text-[11px] leading-5 text-[var(--color-text-muted)]">
                            Sent only with the First follow-up offer. Leave blank if you want this follow-up to be text-only.
                          </p>
                        </div>
                        <PromotionFollowUpTranslationsEditor
                          value={item.followUpTranslations || {}}
                          onChange={(followUpTranslations) => updateItem(index, { followUpTranslations })}
                        />
                        <p className="rounded-xl bg-[var(--color-primary-light)]/45 px-3 py-2.5 text-[11px] leading-5 text-[var(--color-text-muted)]">
                          Requires Tools → Automated follow-up to be on. This uses the Follow-up 1 timing and can replace its normal message only for an eligible recent price/package enquiry.
                        </p>
                      </div>
                    )}

                    <details className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2">
                      <summary className="min-h-11 cursor-pointer py-3 text-xs font-semibold text-[var(--color-text-muted)]">Advanced details</summary>
                      <div className="mt-3">
                        <label className={labelClass}>Internal campaign name</label>
                        <input
                          className={inputClass}
                          value={item.name}
                          placeholder={item.linkedService ? `${item.linkedService} Promotion` : "October promotion"}
                          onChange={(e) => updateItem(index, { name: e.target.value })}
                        />
                        <p className="mt-1.5 text-[11px] text-[var(--color-text-muted)]">Used internally to identify this promotion. Customers do not see it.</p>
                      </div>
                    </details>

                    <div className="flex flex-col-reverse gap-2 border-t border-[var(--color-border)] pt-3 sm:flex-row sm:items-center sm:justify-between">
                      <button
                        type="button"
                        onClick={() => removePromotion(index)}
                        className="h-11 rounded-xl px-3 text-xs font-semibold text-[var(--color-danger)] hover:bg-[var(--color-danger-light)] sm:h-10"
                      >
                        Remove promotion
                      </button>
                      <button
                        type="button"
                        onClick={() => setOpenIndex(null)}
                        className="h-11 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 text-xs font-semibold sm:h-10"
                      >
                        Close editor
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={addPromotion}
          disabled={serviceNames.length === 0}
          className="h-11 w-full rounded-xl border border-dashed border-[var(--color-border)] px-3 text-sm font-semibold text-[var(--color-text-muted)] hover:bg-[var(--color-bg)] disabled:opacity-50"
        >
          + Add promotion
        </button>
      </div>

      <div className="mt-5">
        <SaveButton saving={saving} onClick={handleSave} label="Save promotions" />
      </div>

      <div className="mt-8 border-t border-[var(--color-border)] pt-7">
        <InboxAdOpeningsSection config={config} onSaved={onSaved} onError={onError} />
      </div>
      <div className="mt-8 border-t border-[var(--color-border)] pt-7">
        <ResultMediaSection config={config} onSaved={onSaved} onError={onError} />
      </div>
    </div>
  );
}

function InboxAdOpeningsSection({ config, onSaved, onError }) {
  const [items, setItems] = useState(() => (config.inboxAdOpenings || []).map(item => ({ ...item })));
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    const cleaned = items.map(item => ({ label: item.label.trim(), opening: item.opening.trim() }));
    if (cleaned.length > 50 || cleaned.some(item => !item.label || !item.opening || item.label.length > 100 || item.opening.length > 500)) {
      onError("Enter a campaign label (up to 100 characters) and exact opening message (up to 500 characters) for each of at most 50 entries.");
      return;
    }
    const keys = cleaned.map(item => item.opening.normalize("NFKC").trim().replace(/[ \t]+/g, " "));
    if (new Set(keys).size !== keys.length) {
      onError("Each campaign opening message must be unique.");
      return;
    }
    setSaving(true);
    try {
      const updated = await api.updateConfig({ inboxAdOpenings: cleaned });
      setItems((updated.inboxAdOpenings || []).map(item => ({ ...item })));
      onSaved(updated);
    } catch (err) {
      onError(err.message || "Couldn't save suspected ad opening messages.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <SectionHeading title="Suspected Meta Ad banner" description="Show an unverified Inbox banner when Meta omits the ad referral and the first customer message matches a known campaign opening." />
      <p className="mb-4 text-xs text-[var(--color-text-muted)]">
        Paste the complete prefilled WhatsApp message from the ad. Avoid generic enquiries such as Hi or price questions. This only changes the Inbox display, not ad reporting, AI replies, follow-ups, consent or billing. Remove all entries and save to disable the fallback.
      </p>
      <RepeatableListEditor
        items={items}
        fields={[
          { key: "label", label: "Campaign label", placeholder: "e.g. 3D + 9D combo" },
          { key: "opening", label: "Exact prefilled WhatsApp message", type: "textarea", rows: 3 },
        ]}
        onChange={setItems}
        emptyItem={{ label: "", opening: "" }}
        addLabel="Add campaign opening"
        onError={onError}
      />
      <div className="mt-4">
        <SaveButton saving={saving} onClick={handleSave} label="Save campaign openings" />
      </div>
    </div>
  );
}

function ResultMediaItemsEditor({ items, onChange, onError }) {
  function updateItem(index, patch) {
    const next = items.slice();
    next[index] = { ...next[index], ...patch };
    onChange(next);
  }

  function removeItem(index) {
    onChange(items.filter((_, itemIndex) => itemIndex !== index));
  }

  function addItem() {
    if (items.length >= 10) return;
    onChange([...items, { imageUrl: "", caption: "", mediaTranslations: {} }]);
  }

  return (
    <div className="space-y-3">
      {items.map((item, index) => (
        <div
          key={index}
          className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5"
        >
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-xs font-bold">Example {index + 1}</p>
            <button
              type="button"
              onClick={() => removeItem(index)}
              className="h-11 rounded-xl px-3 text-xs font-semibold text-[var(--color-danger)] hover:bg-[var(--color-danger-light)] sm:h-9 sm:rounded-lg sm:px-2.5"
            >
              Remove
            </button>
          </div>

          <div className="grid gap-4">
            <div>
              <label className={labelClass}>Before / After image</label>
              <ImageFieldEditor
                value={item.imageUrl || ""}
                onChange={(imageUrl) => updateItem(index, { imageUrl })}
                onError={onError}
                uploadImage={api.uploadResultMediaImage}
                alt="Before and after result example"
                allowUrl={false}
              />
              <p className="mt-2 text-[11px] leading-relaxed text-[var(--color-text-muted)]">
                Upload result photos here instead of using a public link. The stored image is private
                to signed-in staff and is sent to Meta through a temporary/provider upload path.
              </p>
            </div>
            <div>
              <label className={labelClass}>Caption sent with this example</label>
              <textarea
                rows={3}
                className={textareaClass}
                value={item.caption || ""}
                placeholder="Keep this factual and avoid guaranteed-result claims."
                onChange={(event) => updateItem(index, { caption: event.target.value })}
              />
            </div>
            <MediaTranslationsEditor
              title="English / BM / 中文 Before & After versions"
              value={item.mediaTranslations || {}}
              onChange={(mediaTranslations) => updateItem(index, { mediaTranslations })}
              onError={onError}
              uploadImage={api.uploadResultMediaImage}
              allowUrl={false}
            />
          </div>
        </div>
      ))}

      <button
        type="button"
        onClick={addItem}
        disabled={items.length >= 10}
        className="h-11 w-full rounded-xl border border-dashed border-[var(--color-border)] px-3 text-sm font-semibold text-[var(--color-text-muted)] hover:bg-[var(--color-surface)] disabled:opacity-50"
      >
        + Add result example
      </button>
    </div>
  );
}

function ResultMediaSection({ config, onSaved, onError }) {
  const serviceNames = (config.services || []).map((service) => service.name).filter(Boolean);
  const [sets, setSets] = useState(() =>
    (config.resultMedia || []).map((entry) => ({
      service: entry.service || "",
      relatedServices: Array.isArray(entry.relatedServices) ? entry.relatedServices : [],
      enabled: entry.enabled === true,
      triggerMode: ["off", "price_only", "service_enquiry"].includes(entry.triggerMode)
        ? entry.triggerMode
        : entry.sendAfterPrice === true
          ? "price_only"
          : "off",
      autoSendCount:
        Number.isInteger(entry.autoSendCount) && entry.autoSendCount >= 1
          ? Math.min(entry.autoSendCount, 2)
          : 1,
      items: Array.isArray(entry.items)
        ? entry.items.map((item) => ({
            imageUrl: item.imageUrl || "",
            caption: item.caption || "",
            mediaTranslations: { ...(item.mediaTranslations || {}) },
          }))
        : [],
    }))
  );
  const [openIndex, setOpenIndex] = useState(null);
  const [saving, setSaving] = useState(false);

  function updateSet(index, patch) {
    const next = sets.slice();
    next[index] = { ...next[index], ...patch };
    setSets(next);
  }

  function addSet() {
    const used = new Set(sets.map((entry) => entry.service).filter(Boolean));
    const service = serviceNames.find((name) => !used.has(name)) || "";
    const next = [
      ...sets,
      {
        service,
        relatedServices: [],
        enabled: true,
        triggerMode: "service_enquiry",
        autoSendCount: 1,
        items: [{ imageUrl: "", caption: "", mediaTranslations: {} }],
      },
    ];
    setSets(next);
    setOpenIndex(next.length - 1);
  }

  function removeSet(index) {
    setSets(sets.filter((_, itemIndex) => itemIndex !== index));
    setOpenIndex((current) => {
      if (current === index) return null;
      if (current != null && current > index) return current - 1;
      return current;
    });
  }

  async function handleSave() {
    const cleaned = sets
      .filter((entry) =>
        String(entry.service || "").trim() ||
        (Array.isArray(entry.items) &&
          entry.items.some(
            (item) =>
              String(item?.imageUrl || "").trim() ||
              String(item?.caption || "").trim() ||
              hasMediaTranslation(item?.mediaTranslations)
          ))
      )
      .map((entry) => {
        const items = (Array.isArray(entry.items) ? entry.items : [])
          .filter(
            (item) =>
              String(item?.imageUrl || "").trim() ||
              String(item?.caption || "").trim() ||
              hasMediaTranslation(item?.mediaTranslations)
          )
          .map((item) => ({
            imageUrl: String(item.imageUrl || "").trim(),
            caption: String(item.caption || "").trim(),
            ...(Object.keys(cleanMediaTranslations(item.mediaTranslations)).length
              ? { mediaTranslations: cleanMediaTranslations(item.mediaTranslations) }
              : {}),
          }));

        return {
          service: String(entry.service || "").trim(),
          relatedServices: [...new Set((Array.isArray(entry.relatedServices) ? entry.relatedServices : [])
            .filter((name) => serviceNames.includes(name) && name !== entry.service))],
          enabled: entry.enabled === true,
          triggerMode: ["off", "price_only", "service_enquiry"].includes(entry.triggerMode)
            ? entry.triggerMode
            : "off",
          autoSendCount: Math.min(
            Math.max(Number(entry.autoSendCount) || 1, 1),
            2,
            Math.max(items.length, 1)
          ),
          items,
        };
      });

    const canonicalServices = new Set(serviceNames.map((name) => name.toLowerCase()));
    const seenServices = new Set();
    for (const entry of cleaned) {
      const normalized = entry.service.toLowerCase();
      if (!entry.service || !canonicalServices.has(normalized)) {
        onError("Every result-media set must link to a configured service.");
        return;
      }
      if (seenServices.has(normalized)) {
        onError(`Only one result-media set can be used for ${entry.service}. Add more examples inside the same set.`);
        return;
      }
      seenServices.add(normalized);

      if (entry.items.length < 1) {
        onError(`Add at least one result example for ${entry.service}.`);
        return;
      }
      if (entry.items.some((item) => !item.imageUrl || !item.caption)) {
        onError(`Every result example for ${entry.service} needs both an image and caption.`);
        return;
      }
    }

    setSaving(true);
    try {
      const updated = await api.updateConfig({ resultMedia: cleaned });
      setSets(cleaned);
      setOpenIndex(null);
      onSaved(updated);
    } catch (err) {
      onError(err.message || "Couldn't save result examples.");
    } finally {
      setSaving(false);
    }
  }

  const allServicesUsed =
    serviceNames.length > 0 &&
    serviceNames.every((name) => sets.some((entry) => entry.service === name));

  return (
    <div>
      <div className="mb-5">
        <h3 className="font-display text-base font-bold sm:text-lg">Before & After</h3>
        <p className="mt-1 text-xs leading-relaxed text-[var(--color-text-muted)] sm:text-sm">
          Add approved result examples for each service and choose when the AI may send them.
        </p>
        <details className="mt-2 rounded-xl bg-[var(--color-bg)] px-3 py-1.5">
          <summary className="min-h-10 cursor-pointer py-2 text-[11px] font-semibold text-[var(--color-text-muted)]">
            How automatic sending works
          </summary>
          <p className="pb-2 text-[11px] leading-5 text-[var(--color-text-muted)]">
            A clear service enquiry can be detected from the customer message, the current conversation, or a matching Meta ad. Result media has a 7-day cooldown, then rotates to the next configured example.
          </p>
        </details>
      </div>

      {serviceNames.length === 0 && (
        <p className="mb-4 rounded-xl bg-[var(--color-accent-light)] p-3 text-xs">
          Add at least one service before creating result examples.
        </p>
      )}

      <div className="space-y-3">
        {sets.map((entry, index) => {
          const expanded = openIndex === index;
          const usedByOthers = new Set(
            sets
              .filter((_, itemIndex) => itemIndex !== index)
              .map((item) => item.service)
              .filter(Boolean)
          );

          return (
            <div
              key={index}
              className="overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]"
            >
              <div className="grid gap-3 p-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:p-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold sm:text-base">
                    {entry.service || "New result set"}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-[var(--color-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--color-text-muted)]">
                      {entry.items.length} example{entry.items.length === 1 ? "" : "s"}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        entry.enabled && entry.triggerMode !== "off"
                          ? "bg-[var(--color-primary-light)] text-[var(--color-primary)]"
                          : "bg-[var(--color-bg)] text-[var(--color-text-muted)]"
                      }`}
                    >
                      {entry.enabled && entry.triggerMode !== "off" ? "Auto-send on" : "Auto-send off"}
                    </span>
                  </div>
                  <p className="mt-2 text-xs leading-5 text-[var(--color-text-muted)]">
                    Sends {Math.min(entry.autoSendCount || 1, Math.max(entry.items.length, 1))} example
                    {Math.min(entry.autoSendCount || 1, Math.max(entry.items.length, 1)) === 1 ? "" : "s"} per eligible{" "}
                    {entry.triggerMode === "service_enquiry"
                      ? "service enquiry"
                      : entry.triggerMode === "price_only"
                        ? "price enquiry"
                        : "reply (auto-send disabled)"}
                    .
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpenIndex(expanded ? null : index)}
                  className="h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-xs font-semibold sm:h-10 sm:w-auto sm:shrink-0"
                >
                  {expanded ? "Close editor" : "Edit set"}
                </button>
              </div>

              {expanded && (
                <div className="border-t border-[var(--color-border)] bg-[var(--color-bg)] p-3 sm:p-4">
                  <div className="grid gap-4 sm:gap-5">
                    <div>
                      <label className={labelClass}>Service</label>
                      <select
                        className={inputClass}
                        value={entry.service}
                        onChange={(event) => updateSet(index, { service: event.target.value })}
                      >
                        <option value="">Choose the service</option>
                        {serviceNames.map((service) => (
                          <option
                            key={service}
                            value={service}
                            disabled={usedByOthers.has(service)}
                          >
                            {service}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="flex min-h-12 items-start gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-3 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={entry.enabled === true}
                        onChange={(event) => updateSet(index, { enabled: event.target.checked })}
                      />
                      <span>
                        <span className="block font-semibold">Enable result examples</span>
                        <span className="mt-0.5 block text-xs leading-5 text-[var(--color-text-muted)]">
                          Turn this off to keep the examples saved without sending them automatically.
                        </span>
                      </span>
                    </label>

                    <div>
                      <label className={labelClass}>Automatically send when</label>
                      <select
                        className={inputClass}
                        value={entry.triggerMode || "off"}
                        onChange={(event) => updateSet(index, { triggerMode: event.target.value })}
                      >
                        <option value="service_enquiry">Customer asks about this service</option>
                        <option value="price_only">Customer asks the price only</option>
                        <option value="off">Don't auto-send</option>
                      </select>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--color-text-muted)]">
                        Service enquiry mode can use a clear customer message, the current one-service
                        conversation, or unambiguous Meta ad headline/body creative. Greetings, booking, location,
                        admin, safety, complaints, and ambiguous multi-service questions do not trigger it.
                      </p>
                    </div>

                    {serviceNames.filter((name) => name !== entry.service).length > 0 && (
                      <details className="rounded-xl border border-[var(--color-border)] px-3.5 py-3">
                        <summary className="cursor-pointer text-sm font-semibold">
                          Share these examples with related services
                          {entry.relatedServices?.length ? ` (${entry.relatedServices.length})` : ""}
                        </summary>
                        <p className="mt-2 text-xs text-[var(--color-text-muted)]">
                          People asking about these related services can see examples from
                          {entry.service ? ` ${entry.service}` : " this treatment"}. This never shares
                          pricing or makes the two treatments identical.
                        </p>
                        <div className="mt-3 grid gap-2 sm:grid-cols-2">
                          {serviceNames.filter((name) => name !== entry.service).map((name) => (
                            <label key={name} className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={(entry.relatedServices || []).includes(name)}
                                onChange={(event) => updateSet(index, {
                                  relatedServices: event.target.checked
                                    ? [...new Set([...(entry.relatedServices || []), name])]
                                    : (entry.relatedServices || []).filter((candidate) => candidate !== name),
                                })}
                              />
                              <span>{name}</span>
                            </label>
                          ))}
                        </div>
                      </details>
                    )}

                    <div>
                      <label className={labelClass}>Automatic examples per eligible reply</label>
                      <select
                        className={inputClass}
                        value={entry.autoSendCount || 1}
                        onChange={(event) =>
                          updateSet(index, { autoSendCount: Number(event.target.value) })
                        }
                      >
                        <option value={1}>1 example</option>
                        <option value={2}>2 examples</option>
                      </select>
                      <p className="mt-1.5 text-[11px] text-[var(--color-text-muted)]">
                        One is recommended. Examples rotate in the order shown after each 7-day cooldown.
                        If several package graphics were already sent in the same turn, the bot skips result media.
                      </p>
                    </div>

                    <ResultMediaItemsEditor
                      items={entry.items}
                      onChange={(items) => updateSet(index, { items })}
                      onError={onError}
                    />

                    <div className="flex flex-col-reverse gap-2 border-t border-[var(--color-border)] pt-3 sm:flex-row sm:items-center sm:justify-between">
                      <button
                        type="button"
                        onClick={() => removeSet(index)}
                        className="h-11 rounded-xl px-3 text-xs font-semibold text-[var(--color-danger)] hover:bg-[var(--color-danger-light)] sm:h-10"
                      >
                        Remove result set
                      </button>
                      <button
                        type="button"
                        onClick={() => setOpenIndex(null)}
                        className="h-11 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 text-xs font-semibold sm:h-10"
                      >
                        Close editor
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={addSet}
          disabled={serviceNames.length === 0 || allServicesUsed}
          className="h-11 w-full rounded-xl border border-dashed border-[var(--color-border)] px-3 text-sm font-semibold text-[var(--color-text-muted)] hover:bg-[var(--color-bg)] disabled:opacity-50"
        >
          + Add Before / After set
        </button>
      </div>

      <div className="mt-5">
        <SaveButton saving={saving} onClick={handleSave} label="Save result examples" />
      </div>
    </div>
  );
}

function suggestedAdReply(service, businessName) {
  const clinicName = String(businessName || "我们").trim();
  const name = String(service || "").trim();
  const isPelvic = /骨盆|pelvic/i.test(name);
  const is3d = /3d/i.test(name);
  const is9d = /9d/i.test(name);
  let zh = `Hi～欢迎来到我们这里 😊\n\n看到你对${name}有兴趣～\n\n你比较想了解护理过程，还是想先看看适不适合自己呢？`;
  if (isPelvic) zh = `Hi～欢迎来到 ${clinicName} 😊\n\n看到你对我们的骨盆调理有兴趣～\n\n想了解一下，你目前比较在意的是小腹突出、腰髋紧绷，还是体态不平衡呢？`;
  else if (is3d && !is9d) zh = `Hi～欢迎来到 ${clinicName} 😊\n\n看到你对我们的 3D 小颜术有兴趣～\n\n你目前比较想改善脸部轮廓、大小脸，还是下颌线不明显的问题呢？`;
  else if (is9d && !is3d) zh = `Hi～欢迎来到 ${clinicName} 😊\n\n看到你对我们的 9D 逆龄抗衰有兴趣～\n\n想了解一下，你比较在意脸部松弛、轮廓下垂，还是整体紧致度呢？`;
  return {
    zh,
    en: `Hi! Thanks for reaching out 😊\n\nI see you're interested in ${name}. What would you most like to know about it?`,
    ms: `Hai! Terima kasih kerana menghubungi kami 😊\n\nSaya nampak anda berminat dengan ${name}. Apa yang anda ingin tahu tentang rawatan ini?`,
  };
}

const RECOVERY_BUTTON_OPTIONS = [
  ["neutro_131060_pelvic","骨盆调理"],["neutro_131060_pulse","脉冲波调理"],["neutro_131060_3d","3D 小颜术"],
  ["neutro_131060_9d","9D 逆龄抗衰"],["neutro_131060_breast","胸部护理"],["neutro_131060_other","其他护理"],
];

function AiBehaviorTab({ config, onSaved, onError }) {
  const ui = getBusinessTerminology(config);
  const [form, setForm] = useState({
    messagingStyle: config.messagingStyle || "",
    closingPlaybook: config.closingPlaybook || "",
    sop: config.sop || "",
    aiPricingIntentMode: config.aiPricingIntentMode || "off",
    aiReplyAuthorityMode: config.aiReplyAuthorityMode || "legacy",
    aiPricingOfferEnquiriesEnabled: config.aiPricingOfferEnquiriesEnabled === true,
    ...(config.services?.some(s=>s.name==="脉冲波调理") ? {recoveryTreatmentOrder: config.recoveryTreatmentOrder || RECOVERY_BUTTON_OPTIONS.map(([id])=>id)} : {}),
    adFirstReply: {
      enabled: config.adFirstReply?.enabled === true,
      rm68ImageUrl: config.adFirstReply?.rm68ImageUrl || "",
      replies: (config.adFirstReply?.replies || []).map(item => ({
        service: item.service,
        translations: { zh: item.translations?.zh || "", en: item.translations?.en || "", ms: item.translations?.ms || "" },
      })),
    },
  });
  const [newAdService, setNewAdService] = useState("");
  const configuredAdServices = (config.services || []).map(item => item.name).filter(Boolean);
  const availableAdServices = configuredAdServices.filter(service =>
    !(form.adFirstReply?.replies || []).some(item => item.service === service)
  );
  const updateAdFirstReply = (updater) => {
    setForm(prev => ({ ...prev, adFirstReply: updater(prev.adFirstReply) }));
  };
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    setSaving(true);
    try {
      const updated = await api.updateConfig(form);
      onSaved(updated);
    } catch (err) {
      onError(err.message || "Couldn't save AI behavior settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <SectionHeading
        title="AI Behavior"
        description="Read literally by the AI as instructions, not just background — edit carefully, since these directly shape every reply."
      />
      {config.businessType === "tcm_clinic" && /^neutro\s+sense\b/i.test(config.businessName || config.clinicName || "") &&
        <Field label="AI reply authority" hint="Controls optional conversational rewrites. Verified prices, clinical safety, staff takeover, appointments and delivery checks always apply.">
          <select className={inputClass} value={form.aiReplyAuthorityMode}
            onChange={event => setForm({...form,aiReplyAuthorityMode:event.target.value})}>
            <option value="legacy">Current behavior</option>
            <option value="observe">AI-first observation: preserve replies and log skipped rewrites</option>
            <option value="enabled">AI-first: preserve safe conversational replies</option>
          </select>
          {form.aiPricingIntentMode !== "enabled" && <p className="mt-2 text-xs text-[var(--color-text-muted)]">AI-first requires verified AI pricing decisions to be enabled. Until then current behavior remains active.</p>}
        </Field>}
      <Field label="AI pricing graphic decisions" hint="Per-client rollout. Shadow logs AI pricing decisions without changing what gets sent.">
        <select className={inputClass} value={form.aiPricingIntentMode}
          onChange={(event) => setForm({ ...form, aiPricingIntentMode: event.target.value })}>
          <option value="off">Off: existing pricing trigger</option>
          <option value="shadow">Shadow: record AI decisions only</option>
          <option value="enabled">Enabled: verified AI pricing decisions</option>
        </select>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.aiPricingOfferEnquiriesEnabled}
            onChange={(event) => setForm({ ...form, aiPricingOfferEnquiriesEnabled: event.target.checked })} />
          Also allow questions asking for available packages or offers
        </label>
        <p className="mt-2 text-xs text-[var(--color-text-muted)]">
          Leave unchecked to send promotion images only for monetary price enquiries.
          Staff takeover, duplicate, verified offer and channel billing checks always apply.
        </p>
      </Field>
      {form.recoveryTreatmentOrder && <Field label="Meta 131060 recovery buttons" hint="Two consecutive sets of three visible WhatsApp buttons. Reorder the six options; ordinary ad replies are unchanged.">
        {form.recoveryTreatmentOrder.map((id,index)=><label key={index} className="mb-2 flex items-center gap-2 text-sm">
          <span>Message {index<3?1:2}, option {index%3+1}</span>
          <select className={inputClass} value={id} onChange={event=>{
            const next=[...form.recoveryTreatmentOrder];
            const oldIndex=next.indexOf(event.target.value);
            [next[index],next[oldIndex]]=[next[oldIndex],next[index]];
            setForm({...form,recoveryTreatmentOrder:next});
          }}>{RECOVERY_BUTTON_OPTIONS.map(([value,title])=><option key={value} value={value}>{title}</option>)}</select>
        </label>)}
      </Field>}
      <Field label="Fixed first reply for Meta ad leads" hint="Save a Gemini reply-generation call when a new ad lead sends a standard prefilled enquiry.">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.adFirstReply.enabled}
            onChange={(event) => updateAdFirstReply(current => ({ ...current, enabled: event.target.checked }))} />
          Use a fixed first reply for recognised ad enquiries
        </label>
        <p className="mt-2 text-xs text-[var(--color-text-muted)]">
          Only for a first message linked to a recent Meta ad with a verified treatment.
          Simple interest messages can use the fixed reply even when customers type them manually.
          Price, booking, clinical and multi-part questions go to AI. Missing language replies also use AI.
          Your saved opening is not automatically extended with another assessment question.
          Existing Before / After, pricing, delivery and follow-up rules remain in place.
        </p>
        {/^(?:neutro\s+sense\s+tcm)(?:\s+centre)?$/i.test(
          String(config.businessName || "").trim()
        ) && (
          <div className="mt-4 rounded-xl border border-[var(--color-border)] p-3.5">
            <p className="text-sm font-semibold">RM68 breast-care campaign graphic</p>
            <p className="mt-1 mb-3 text-xs text-[var(--color-text-muted)]">
              Optional. Sent once after the welcome text to verified RM68 Meta ad enquiries only.
              The poster describes the 45-minute chest-care session; the complimentary
              moxibustion treatment brings the total visit to approximately 1 hour 30 minutes.
              This does not affect the regular RM388 Pulse Wave promotion.
            </p>
            <ImageFieldEditor
              value={form.adFirstReply.rm68ImageUrl}
              alt="Neutro RM68 campaign artwork"
              allowUrl={false}
              onError={onError}
              onChange={(uploadedUrl) => {
                let path = "";
                if (uploadedUrl) {
                  try { path = new URL(uploadedUrl, window.location.origin).pathname; }
                  catch { onError("Please upload a campaign image."); return; }
                }
                if (path && !/^\/promo-images\/[1-9][0-9]{0,9}$/.test(path)) {
                  onError("Only a Settings-uploaded promotion image can be used here.");
                  return;
                }
                updateAdFirstReply(current => ({ ...current, rm68ImageUrl: path }));
              }}
            />
            <p className="mt-2 text-xs text-[var(--color-text-muted)]">
              After uploading, click Save AI behavior. Previously contacted leads will not be
              sent the image again automatically.
            </p>
          </div>
        )}
        <div className="mt-4 space-y-4">
          {form.adFirstReply.replies.map((item, index) => (
            <div key={item.service} className="rounded-xl border border-[var(--color-border)] p-3.5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">{item.service}</span>
                <button type="button" className="text-xs font-medium text-red-600 hover:underline"
                  onClick={() => updateAdFirstReply(current => ({
                    ...current, replies: current.replies.filter((_, i) => i !== index),
                  }))}>Remove</button>
              </div>
              {[
                ["zh", "Chinese reply"],
                ["en", "English reply"],
                ["ms", "Malay reply"],
              ].map(([language, label]) => (
                <label key={language} className="mb-3 block">
                  <span className={labelClass}>{label}</span>
                  <textarea rows={3} maxLength={1200} className={textareaClass}
                    value={item.translations[language] || ""}
                    onChange={(event) => updateAdFirstReply(current => ({
                      ...current,
                      replies: current.replies.map((reply, i) => i === index ? {
                        ...reply,
                        translations: { ...reply.translations, [language]: event.target.value },
                      } : reply),
                    }))}
                  />
                </label>
              ))}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <select aria-label="Treatment for fixed ad reply" className={`${inputClass} min-w-0 flex-1`}
              value={form.adFirstReply.replies.length < 30 && availableAdServices.includes(newAdService) ? newAdService : ""}
              onChange={(event) => setNewAdService(event.target.value)}>
              <option value="">Select a treatment</option>
              {availableAdServices.map(service => <option key={service} value={service}>{service}</option>)}
            </select>
            <button type="button" disabled={form.adFirstReply.replies.length >= 30 || !availableAdServices.includes(newAdService)}
              className="min-h-11 rounded-xl border border-[var(--color-border)] px-4 text-sm font-semibold disabled:opacity-50"
              onClick={() => {
                updateAdFirstReply(current => ({
                  ...current,
                  replies: current.replies.length >= 30 ? current.replies : [...current.replies, {
                    service: newAdService, translations: suggestedAdReply(newAdService, config.businessName || config.clinicName),
                  }],
                }));
                setNewAdService("");
              }}>Add treatment</button>
          </div>
        </div>
      </Field>
      <Field label="Texting style" hint="Concrete rules for how the AI writes messages (length, tone, punctuation, etc.).">
        <textarea
          rows={10}
          className={`${textareaClass} min-h-52 font-mono text-[13px] sm:min-h-72`}
          value={form.messagingStyle}
          onChange={(e) => setForm({ ...form, messagingStyle: e.target.value })}
        />
      </Field>
      <Field label="Conversion playbook" hint={`How the AI should guide interested ${ui.customerPlural} toward the next sensible sales step.`}>
        <textarea
          rows={10}
          className={`${textareaClass} min-h-52 font-mono text-[13px] sm:min-h-72`}
          value={form.closingPlaybook}
          onChange={(e) => setForm({ ...form, closingPlaybook: e.target.value })}
        />
      </Field>
      <Field label="Standard operating procedures" hint="Internal business rules, policies, exceptions, and situations that need staff confirmation.">
        <textarea
          rows={10}
          className={`${textareaClass} min-h-52 font-mono text-[13px] sm:min-h-72`}
          value={form.sop}
          onChange={(e) => setForm({ ...form, sop: e.target.value })}
        />
      </Field>
      <SaveButton saving={saving} onClick={handleSave} />
    </div>
  );
}

function EscalationTab({ config, onSaved, onError }) {
  const ui = getBusinessTerminology(config);
  const protectedGuardrails = cleanStrings(config.clientSetup?.protectedGuardrails || []);
  const protectedSet = new Set(protectedGuardrails);
  const initialCustom = (config.guardrails || []).filter((rule) => !protectedSet.has(rule));
  const [form, setForm] = useState({
    escalation: { ...config.escalation, outOfScopeTriggers: [...(config.escalation.outOfScopeTriggers || [])] },
    customGuardrails: initialCustom,
  });
  const [saving, setSaving] = useState(false);

  function setEscalation(key, value) {
    setForm((prev) => ({ ...prev, escalation: { ...prev.escalation, [key]: value } }));
  }

  async function handleSave() {
    const cleanedTriggers = cleanStrings(form.escalation.outOfScopeTriggers);
    const cleanedCustom = cleanStrings(form.customGuardrails);
    if (!form.escalation.handoffMessage.trim()) {
      onError("The handoff message can't be empty.");
      return;
    }
    if (cleanedTriggers.length === 0) {
      onError("Keep at least one handoff trigger.");
      return;
    }
    const guardrails = [...new Set([...protectedGuardrails, ...cleanedCustom])];
    if (guardrails.length === 0) {
      onError("Keep at least one AI guardrail.");
      return;
    }
    setSaving(true);
    try {
      const updated = await api.updateConfig({
        escalation: { ...form.escalation, outOfScopeTriggers: cleanedTriggers },
        guardrails,
      });
      setForm({
        escalation: { ...form.escalation, outOfScopeTriggers: cleanedTriggers },
        customGuardrails: cleanedCustom,
      });
      onSaved(updated);
    } catch (err) {
      onError(err.message || "Couldn't save handoff & rules.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <SectionHeading
        title="Handoff & Rules"
        description="When the AI should stop and bring in a human, plus industry safety rules and any extra client-specific boundaries."
      />
      <Field label={`Hand off to a human when the ${ui.customerSingular} asks about...`}>
        <StringListEditor
          items={form.escalation.outOfScopeTriggers}
          onChange={(v) => setEscalation("outOfScopeTriggers", v)}
          addLabel="Add trigger"
          placeholder="e.g. Complaints or refund requests"
        />
      </Field>
      <Field label="Handoff message" hint={`What the AI says to the ${ui.customerSingular} when it hands off.`}>
        <textarea
          rows={2}
          className={textareaClass}
          value={form.escalation.handoffMessage}
          onChange={(e) => setEscalation("handoffMessage", e.target.value)}
        />
      </Field>
      <Field label="Internal note" hint={`Reminder to staff about how this channel is monitored — not shown to ${ui.customerPlural}.`}>
        <input
          className={inputClass}
          value={form.escalation.handoffNote}
          onChange={(e) => setEscalation("handoffNote", e.target.value)}
        />
      </Field>
      {protectedGuardrails.length > 0 && (
        <div className="mb-5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4">
          <p className="text-sm font-bold">Built-in industry safety rules</p>
          <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">These come from the selected industry profile and cannot be removed here.</p>
          <ul className="mt-3 space-y-2 text-xs leading-5 text-[var(--color-text-muted)]">
            {protectedGuardrails.map((rule) => <li key={rule}>🔒 {rule}</li>)}
          </ul>
        </div>
      )}
      <Field label="Additional client-specific guardrails" hint="Optional rules added on top of the built-in industry safeguards.">
        <StringListEditor
          items={form.customGuardrails}
          onChange={(v) => setForm((prev) => ({ ...prev, customGuardrails: v }))}
          addLabel="Add client rule"
          placeholder="e.g. Never quote delivery outside West Malaysia"
        />
      </Field>
      <SaveButton saving={saving} onClick={handleSave} />
    </div>
  );
}
