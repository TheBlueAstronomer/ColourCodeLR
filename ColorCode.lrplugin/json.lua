--
-- json.lua
--
-- Lightweight, self-contained Lua 5.1 compatible JSON encoder & decoder
-- (MIT-style implementation modeled after rxi/json.lua, no external deps).
--

local json = { _version = "1.0.0" }

local MAX_DEPTH = 100

-------------------------------------------------------------------------------
-- Encode
-------------------------------------------------------------------------------

local encode

local escape_char_map = {
    ["\\"] = "\\\\",
    ["\""] = "\\\"",
    ["\b"] = "\\b",
    ["\f"] = "\\f",
    ["\n"] = "\\n",
    ["\r"] = "\\r",
    ["\t"] = "\\t",
}

local escape_char_map_inv = { ["\\/"] = "/" }
for k, v in pairs(escape_char_map) do
    escape_char_map_inv[v] = k
end

local function escape_char(c)
    return escape_char_map[c] or string.format("\\u%04x", string.byte(c))
end

local function encode_nil()
    return "null"
end

local function encode_table(val, stack, depth)
    local res = {}
    stack = stack or {}
    depth = (depth or 0) + 1

    if depth > MAX_DEPTH then
        error("maximum nesting depth exceeded")
    end

    if stack[val] then
        error("circular reference")
    end

    stack[val] = true

    if next(val) == nil or val[1] ~= nil then
        -- Treat empty tables and tables with index 1 as arrays (check integer keys)
        local n = 0
        local max_i = 0
        for k in pairs(val) do
            if type(k) ~= "number" or k < 1 or math.floor(k) ~= k then
                if val[1] ~= nil then
                    error("invalid table: mixed or invalid key types")
                end
                n = -1
                break
            end
            n = n + 1
            if k > max_i then
                max_i = k
            end
        end

        if n >= 0 and n == max_i then
            for i = 1, max_i do
                res[i] = encode(val[i], stack, depth)
            end
            stack[val] = nil
            return "[" .. table.concat(res, ",") .. "]"
        elseif n >= 0 then
            error("invalid table: sparse array")
        end
    end

    -- Object
    local count = 0
    for k, v in pairs(val) do
        if type(k) ~= "string" then
            error("invalid table: object key must be a string, got " .. type(k))
        end
        count = count + 1
        res[count] = encode(k, stack, depth) .. ":" .. encode(v, stack, depth)
    end
    stack[val] = nil
    return "{" .. table.concat(res, ",") .. "}"
end

local function encode_string(val)
    return '"' .. string.gsub(val, '[%z\1-\31\\"]', escape_char) .. '"'
end

local function encode_number(val)
    if val ~= val or val <= -math.huge or val >= math.huge then
        error("unexpected number value '" .. tostring(val) .. "'")
    end
    return string.format("%.14g", val)
end

local type_func_map = {
    ["nil"] = encode_nil,
    ["table"] = encode_table,
    ["string"] = encode_string,
    ["number"] = encode_number,
    ["boolean"] = tostring,
}

encode = function(val, stack, depth)
    local t = type(val)
    local f = type_func_map[t]
    if f then
        return f(val, stack, depth)
    end
    error("unexpected type '" .. t .. "'")
end

function json.encode(val)
    return encode(val)
end

-------------------------------------------------------------------------------
-- Decode
-------------------------------------------------------------------------------

local parse

local function create_set(...)
    local res = {}
    for i = 1, select("#", ...) do
        res[select(i, ...)] = true
    end
    return res
end

local space_chars = create_set(" ", "\t", "\r", "\n")
local delim_chars = create_set(" ", "\t", "\r", "\n", "]", "}", ",")
local escape_chars = create_set("\\", "/", '"', "b", "f", "n", "r", "t", "u")
local literals = create_set("true", "false", "null")

local literal_map = {
    ["true"] = true,
    ["false"] = false,
    ["null"] = nil,
}

local function next_char(str, idx, set, negate)
    local len = #str
    while idx <= len do
        if set[string.sub(str, idx, idx)] ~= negate then
            return idx
        end
        idx = idx + 1
    end
    return len + 1
end

local function decode_error(str, idx, msg)
    local line_count = 1
    local col_count = 1
    for i = 1, idx - 1 do
        col_count = col_count + 1
        if string.sub(str, i, i) == "\n" then
            line_count = line_count + 1
            col_count = 1
        end
    end
    error(string.format("%s at line %d col %d", msg, line_count, col_count))
end

local function codepoint_to_utf8(n)
    -- Pure Lua 5.1 arithmetic (no bitwise operators)
    local f = math.floor
    if n <= 0x7f then
        return string.char(n)
    elseif n <= 0x7ff then
        return string.char(
            f(n / 64) + 192,
            n % 64 + 128
        )
    elseif n <= 0xffff then
        return string.char(
            f(n / 4096) + 224,
            f(n % 4096 / 64) + 128,
            n % 64 + 128
        )
    elseif n <= 0x10ffff then
        return string.char(
            f(n / 262144) + 240,
            f(n % 262144 / 4096) + 128,
            f(n % 4096 / 64) + 128,
            n % 64 + 128
        )
    end
    error(string.format("invalid unicode codepoint '%x'", n))
end

local function parse_unicode_escape(s, str, idx)
    local n1 = tonumber(string.sub(s, 3, 6), 16)
    local n2 = tonumber(string.sub(s, 9, 12), 16)
    if n2 then
        -- Surrogate pair
        if n1 < 0xd800 or n1 > 0xdbff or n2 < 0xdc00 or n2 > 0xdfff then
            decode_error(str, idx, string.format("invalid unicode surrogate pair '\\u%04x\\u%04x' in string", n1, n2))
        end
        return codepoint_to_utf8((n1 - 0xd800) * 0x400 + (n2 - 0xdc00) + 0x10000)
    end
    if n1 >= 0xd800 and n1 <= 0xdfff then
        decode_error(str, idx, string.format("lone unicode surrogate '\\u%04x' in string", n1))
    end
    return codepoint_to_utf8(n1)
end

local function parse_string(str, i)
    local res = {}
    local res_len = 0
    local j = i + 1
    local k = j
    local len = #str

    while j <= len do
        local x = string.byte(str, j)

        if x < 32 then
            decode_error(str, j, "control character in string")
        elseif x == 92 then -- '\'
            res_len = res_len + 1
            res[res_len] = string.sub(str, k, j - 1)
            j = j + 1
            if j > len then
                decode_error(str, i, "unterminated escape sequence in string")
            end
            local c = string.sub(str, j, j)
            if c == "u" then
                local slice = string.sub(str, j + 1, j + 10)
                local hex = string.match(slice, "^[dD][89aAbB]%x%x\\u[dD][c-fC-F]%x%x")
                    or string.match(slice, "^%x%x%x%x")
                if not hex then
                    decode_error(str, j - 1, "invalid unicode escape in string")
                end
                res_len = res_len + 1
                res[res_len] = parse_unicode_escape("\\u" .. hex, str, j - 1)
                j = j + #hex
            else
                if not escape_chars[c] then
                    decode_error(str, j - 1, "invalid escape char '" .. c .. "' in string")
                end
                res_len = res_len + 1
                res[res_len] = escape_char_map_inv["\\" .. c]
            end
            k = j + 1
        elseif x == 34 then -- '"'
            res_len = res_len + 1
            res[res_len] = string.sub(str, k, j - 1)
            return table.concat(res), j + 1
        end

        j = j + 1
    end

    decode_error(str, i, "expected closing quote for string")
end

local function is_valid_json_number(s)
    -- RFC 8259 number grammar: -?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?
    if string.match(s, "^%-?0%.%d+[eE][+-]?%d+$") then return true end
    if string.match(s, "^%-?0%.%d+$") then return true end
    if string.match(s, "^%-?0[eE][+-]?%d+$") then return true end
    if string.match(s, "^%-?0$") then return true end
    if string.match(s, "^%-?[1-9]%d*%.%d+[eE][+-]?%d+$") then return true end
    if string.match(s, "^%-?[1-9]%d*%.%d+$") then return true end
    if string.match(s, "^%-?[1-9]%d*[eE][+-]?%d+$") then return true end
    if string.match(s, "^%-?[1-9]%d*$") then return true end
    return false
end

local function parse_number(str, i)
    local x = next_char(str, i, delim_chars)
    local s = string.sub(str, i, x - 1)
    if not is_valid_json_number(s) then
        decode_error(str, i, "invalid number '" .. s .. "'")
    end
    local n = tonumber(s)
    if not n then
        decode_error(str, i, "invalid number '" .. s .. "'")
    end
    return n, x
end

local function parse_literal(str, i)
    local x = next_char(str, i, delim_chars)
    local word = string.sub(str, i, x - 1)
    if not literals[word] then
        decode_error(str, i, "invalid literal '" .. word .. "'")
    end
    return literal_map[word], x
end

local function parse_array(str, i, depth)
    local res = {}
    local n = 0
    i = i + 1
    while true do
        local x
        i = next_char(str, i, space_chars, true)
        if string.sub(str, i, i) == "]" then
            i = i + 1
            break
        end
        x, i = parse(str, i, depth)
        n = n + 1
        res[n] = x
        i = next_char(str, i, space_chars, true)
        local chr = string.sub(str, i, i)
        i = i + 1
        if chr == "]" then
            break
        end
        if chr ~= "," then
            decode_error(str, i - 1, "expected ']' or ','")
        end
    end
    return res, i
end

local function parse_object(str, i, depth)
    local res = {}
    i = i + 1
    while true do
        local key, val
        i = next_char(str, i, space_chars, true)
        if string.sub(str, i, i) == "}" then
            i = i + 1
            break
        end
        if string.sub(str, i, i) ~= '"' then
            decode_error(str, i, "expected string for key")
        end
        key, i = parse_string(str, i)
        i = next_char(str, i, space_chars, true)
        if string.sub(str, i, i) ~= ":" then
            decode_error(str, i, "expected ':' after key")
        end
        i = next_char(str, i + 1, space_chars, true)
        val, i = parse(str, i, depth)
        res[key] = val
        i = next_char(str, i, space_chars, true)
        local chr = string.sub(str, i, i)
        i = i + 1
        if chr == "}" then
            break
        end
        if chr ~= "," then
            decode_error(str, i - 1, "expected '}' or ','")
        end
    end
    return res, i
end

local char_func_map = {
    ['"'] = parse_string,
    ["0"] = parse_number,
    ["1"] = parse_number,
    ["2"] = parse_number,
    ["3"] = parse_number,
    ["4"] = parse_number,
    ["5"] = parse_number,
    ["6"] = parse_number,
    ["7"] = parse_number,
    ["8"] = parse_number,
    ["9"] = parse_number,
    ["-"] = parse_number,
    ["t"] = parse_literal,
    ["f"] = parse_literal,
    ["n"] = parse_literal,
    ["["] = parse_array,
    ["{"] = parse_object,
}

parse = function(str, idx, depth)
    depth = (depth or 0) + 1
    if depth > MAX_DEPTH then
        decode_error(str, idx, "maximum nesting depth exceeded")
    end
    local chr = string.sub(str, idx, idx)
    local f = char_func_map[chr]
    if f then
        return f(str, idx, depth)
    end
    decode_error(str, idx, "unexpected character '" .. chr .. "'")
end

function json.decode(str)
    if type(str) ~= "string" then
        error("expected argument of type string, got " .. type(str))
    end
    local idx = next_char(str, 1, space_chars, true)
    if idx > #str then
        decode_error(str, idx, "unexpected end of input")
    end
    local res, next_idx = parse(str, idx, 0)
    next_idx = next_char(str, next_idx, space_chars, true)
    if next_idx <= #str then
        decode_error(str, next_idx, "trailing garbage")
    end
    return res
end

return json
