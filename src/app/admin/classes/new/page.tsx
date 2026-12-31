"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

const PREDEFINED_CLASS_TYPES = [
  "Reformer Pilates",
  "Mat Pilates",
  "Beginner Pilates",
  "Intermediate Pilates",
  "Advanced Pilates",
  "Tower Pilates",
  "Cadillac Pilates",
  "Chair Pilates",
  "Barrel Pilates",
  "Prenatal Pilates",
  "Postnatal Pilates",
  "Senior Pilates",
  "Therapeutic / Rehab Pilates",
  "Private Session",
  "Duet Session",
  "Small Group Reformer",
  "Stretch & Mobility",
  "Core & Strength Pilates",
  "Pilates + Cardio",
  "Pilates Fusion",
  "Athletic Pilates"
];

export default function CreateClassPage() {
  const [title, setTitle] = useState("");
  const [instructor, setInstructor] = useState("");
  const [classDate, setClassDate] = useState("");
  const [classTime, setClassTime] = useState("");
  const [maxCapacity, setMaxCapacity] = useState("");
  const [classTypes, setClassTypes] = useState<string[]>(PREDEFINED_CLASS_TYPES);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const router = useRouter();
  const supabase = createClient();

  useEffect(() => {
    async function fetchClassTypes() {
      const { data, error } = await supabase
        .from("class_types")
        .select("name")
        .order("name", { ascending: true });
      if (!error && data && data.length > 0) {
        setClassTypes(data.map((d: any) => d.name));
      }
    }
    fetchClassTypes();
  }, [supabase]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const capacity = parseInt(maxCapacity);
    if (isNaN(capacity) || capacity <= 0) {
      setError("Capacity must be a positive number.");
      setLoading(false);
      return;
    }

    try {
      const res = await fetch("/api/admin/classes/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessions: [{
          title: title.trim(),
          instructor: instructor.trim(),
          class_date: classDate,
          class_time: classTime,
          max_capacity: capacity,
        }] }),
      });
      const result = await res.json();
      if (!res.ok || !result.success) {
        setError(result.error || "Class could not be created.");
        setLoading(false);
        return;
      }
    } catch {
      setError("Could not reach the scheduling service.");
      setLoading(false);
      return;
    }

    setSuccess(true);
    setLoading(false);

    setTimeout(() => {
      router.push("/admin/classes");
    }, 1500);
  }

  return (
    <div className="max-w-2xl mx-auto animate-fade-in">
      <div className="mb-8">
        <h1 className="text-2xl font-light text-fg">
          Create <span className="font-medium">Class</span>
        </h1>
        <p className="text-sm text-fg-4 mt-1">
          Add a new class to the schedule
        </p>
      </div>

      {success && (
        <div className="mb-6 p-4 rounded-xl bg-green-500/10 border border-green-500/20 text-green-600 text-sm flex items-center gap-2">
          <svg
            className="w-5 h-5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M5 13l4 4L19 7"
            />
          </svg>
          Class created successfully! Redirecting...
        </div>
      )}

      <div className="bg-surface rounded-2xl shadow-lg shadow-rail/5 p-8 border border-line">
        {error && (
          <div className="mb-6 p-3 rounded-lg bg-red-500/10 border border-red-400/20 text-red-500 text-sm">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <label className="block text-sm font-medium text-fg/70 mb-1.5">
              Class Name *
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all text-sm"
              placeholder="e.g. Reformer Group Class, Mat Pilates, PT Session"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-fg/70 mb-1.5">
              Instructor Name
            </label>
            <input
              type="text"
              value={instructor}
              onChange={(e) => setInstructor(e.target.value)}
              required
              className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all"
              placeholder="e.g. Sarah"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-fg/70 mb-1.5">
                Date
              </label>
              <input
                type="date"
                value={classDate}
                onChange={(e) => setClassDate(e.target.value)}
                required
                className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg transition-all"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-fg/70 mb-1.5">
                Time
              </label>
              <input
                type="time"
                value={classTime}
                onChange={(e) => setClassTime(e.target.value)}
                required
                className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg transition-all"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-fg/70 mb-1.5">
              Maximum Members
            </label>
            <input
              type="number"
              value={maxCapacity}
              onChange={(e) => setMaxCapacity(e.target.value)}
              required
              min="1"
              className="w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg placeholder:text-fg-5 transition-all"
              placeholder="e.g. 12"
            />
          </div>

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => router.back()}
              className="px-6 py-3 rounded-xl border border-line text-fg-3 font-medium hover:bg-hover transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-6 py-3 rounded-xl bg-accent text-white font-medium hover:bg-accent-dark transition-colors disabled:opacity-50"
            >
              {loading ? "Creating..." : "Create Class"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
