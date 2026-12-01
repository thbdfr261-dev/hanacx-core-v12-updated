package org.json;
import java.util.*;
// Minimal flat-object stand-in for android.org.json (strings, numbers, booleans, null) - enough for the shim's JSON subset.
public class JSONObject {
    private final Map<String, Object> m = new LinkedHashMap<>();
    private final String s; private int i;
    public JSONObject(String src) throws JSONException {
        s = src; ws(); expect('{'); ws();
        if (peek() == '}') { i++; } else {
            for (;;) { ws(); String k = str(); ws(); expect(':'); ws(); m.put(k, val()); ws();
                char c = next(); if (c == ',') continue; if (c == '}') break; throw new JSONException("bad object at " + i); }
        }
        ws(); if (i != s.length()) throw new JSONException("trailing data");
    }
    private char peek() throws JSONException { if (i >= s.length()) throw new JSONException("eof"); return s.charAt(i); }
    private char next() throws JSONException { char c = peek(); i++; return c; }
    private void expect(char c) throws JSONException { if (next() != c) throw new JSONException("expected " + c + " at " + (i - 1)); }
    private void ws() { while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++; }
    private String str() throws JSONException {
        expect('"'); StringBuilder b = new StringBuilder();
        for (;;) { char c = next();
            if (c == '"') return b.toString();
            if (c < 0x20) throw new JSONException("control char in string");
            if (c != '\\') { b.append(c); continue; }
            char e = next();
            switch (e) { case '"': case '\\': case '/': b.append(e); break; case 'b': b.append('\b'); break; case 'f': b.append('\f'); break;
                case 'n': b.append('\n'); break; case 'r': b.append('\r'); break; case 't': b.append('\t'); break;
                case 'u': b.append((char) Integer.parseInt(s.substring(i, i + 4), 16)); i += 4; break;
                default: throw new JSONException("bad escape"); } }
    }
    private Object val() throws JSONException {
        char c = peek();
        if (c == '"') return str();
        if (s.startsWith("true", i)) { i += 4; return Boolean.TRUE; }
        if (s.startsWith("false", i)) { i += 5; return Boolean.FALSE; }
        if (s.startsWith("null", i)) { i += 4; return null; }
        int b = i; while (i < s.length() && "+-.eE0123456789".indexOf(s.charAt(i)) >= 0) i++;
        if (i == b) throw new JSONException("bad value at " + b);
        try { return Double.valueOf(s.substring(b, i)); } catch (NumberFormatException ex) { throw new JSONException("bad number"); }
    }
    public boolean has(String k) { return m.containsKey(k); }
    public boolean isNull(String k) { return m.get(k) == null; }
    public String getString(String k) throws JSONException { Object o = m.get(k); if (o == null) throw new JSONException("no " + k); return o.toString(); }
    public double getDouble(String k) throws JSONException { Object o = m.get(k); if (o instanceof Double) return (Double) o; throw new JSONException("not a number: " + k); }
    public boolean optBoolean(String k, boolean d) { Object o = m.get(k); return o instanceof Boolean ? (Boolean) o : d; }
}
