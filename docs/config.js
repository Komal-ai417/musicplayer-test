/* ============================================================
   OUR MUSIC - SETTINGS (v2, security upgrade)

   Only these two values identify your Supabase project.
   The anon key is DESIGNED to be public - it is not a secret.
   Everything sensitive lives inside Supabase, server-side:
     - GitHub token + signing secret: Edge Function secrets
     - invite code: the app_config table (private, RLS-locked),
       read only by the database trigger at sign-up
   Nothing in this file - and nothing in this public repo -
   reveals the invite code.
   ============================================================ */

// From Supabase -> Settings -> API:
const SUPABASE_URL = 'https://yowdjxshbfjttcsqvpxx.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlvd2RqeHNoYmZqdHRjc3F2cHh4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjQyNzg1MjEsImV4cCI6MjA3OTg1NDUyMX0.lWv616kO0u4172n7-o3vU9t7z9-Qp0hG6R6uQ-g116Q';

const APP_NAME = 'Our Music';
