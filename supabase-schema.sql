-- Supabase schema for Nova Studio
-- Run this in Supabase SQL Editor

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Users table
CREATE TABLE IF NOT EXISTS users (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Analytics table
CREATE TABLE IF NOT EXISTS analytics (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  ts TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  ip TEXT,
  path TEXT,
  ua TEXT,
  ref TEXT
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_analytics_ts ON analytics(ts DESC);
CREATE INDEX IF NOT EXISTS idx_analytics_ip ON analytics(ip);

-- Enable Row Level Security (optional, for security)
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public analytics insert" ON analytics;
DROP POLICY IF EXISTS "Allow public analytics select" ON analytics;
DROP POLICY IF EXISTS "Allow user registration" ON users;
DROP POLICY IF EXISTS "Allow user login" ON users;
