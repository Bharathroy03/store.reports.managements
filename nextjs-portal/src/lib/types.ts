export type UserRole = "admin" | "member";

export interface Profile {
  id: string;
  full_name: string;
  name?: string;
  email: string;
  role: UserRole;
  initials: string;
  created_at?: string;
}

export type FormFieldType =
  | "Short Text"
  | "Number"
  | "Date"
  | "Dropdown"
  | "Checkbox";

export interface FormField {
  id: string;
  label: string;
  type: FormFieldType;
  options: string[];
  required: boolean;
}

export interface FormTemplate {
  id: string;
  title: string;
  description: string;
  subtitle?: string;
  fields: FormField[];
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface FormSubmission {
  id: string;
  form_id: string;
  user_id: string;
  task_id?: string | null;
  answers: Record<string, string | boolean>;
  created_at: string;
}

export type TaskStatus = "Pending" | "Completed";

export interface TaskItem {
  id: string;
  form_id: string;
  assignee_id: string;
  assigned_by?: string | null;
  due_date: string;
  status: TaskStatus;
  completed_at?: string | null;
  created_at?: string;
}

export type ReportFieldType = "Text" | "Number" | "Date";

export interface ReportField {
  id: string;
  label: string;
  type: ReportFieldType;
}

export interface ReportTemplate {
  id: string;
  title: string;
  subtitle: string;
  fields: ReportField[];
  show_date_stamp: boolean;
  include_kpi_summary: boolean;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}
