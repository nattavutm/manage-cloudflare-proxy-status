/**
 * Cloudflare Worker for managing DNS Proxy Mode with Web UI
 * 
 * Features:
 * - Web UI for easy DNS proxy management
 * - API endpoints for programmatic access
 * - Toggle and set proxy mode functionality
 */

export default {
  async fetch(request, env) {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // Serve web UI on root path
    if (path === '/' && request.method === 'GET') {
      return new Response(getWebUI(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
    }

    // API endpoint for managing DNS with custom credentials
    if (path === '/api/dns/manage' && request.method === 'POST') {
      return await handleManageDNS(request, corsHeaders);
    }

    // API endpoint for listing DNS records with custom credentials
    if (path === '/api/dns/list' && request.method === 'POST') {
      return await handleListDNSRecords(request, corsHeaders);
    }

    // Legacy endpoints (requires env.API_KEY authentication)
    const apiKey = request.headers.get('X-API-Key');
    if (!apiKey || apiKey !== env.API_KEY) {
      return new Response(JSON.stringify({ 
        success: false, 
        error: 'Unauthorized - Invalid API Key' 
      }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (path === '/dns/records' && request.method === 'GET') {
      return await handleListRecords(env, corsHeaders);
    }
    
    if (path === '/dns/proxy/toggle' && request.method === 'POST') {
      return await handleToggleProxy(request, env, corsHeaders);
    }

    if (path === '/dns/proxy/set' && request.method === 'POST') {
      return await handleSetProxy(request, env, corsHeaders);
    }

    return new Response(JSON.stringify({
      success: false,
      error: 'Not Found'
    }), {
      status: 404,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
};

/**
 * Handle DNS management with custom credentials from request
 */
async function handleManageDNS(request, corsHeaders) {
  try {
    const body = await request.json();
    const { accountId, apiToken, zoneId, recordName, recordId, action, proxied } = body;

    // Validate required fields
    if (!apiToken || !zoneId) {
      return new Response(JSON.stringify({
        success: false,
        error: 'API Token and Zone ID are required'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    let targetRecordId = recordId;

    // If recordName is provided, find the record ID
    if (!targetRecordId && recordName) {
      const findResponse = await fetch(
        `https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records?name=${encodeURIComponent(recordName)}`,
        {
          headers: {
            'Authorization': `Bearer ${apiToken}`,
            'Content-Type': 'application/json'
          }
        }
      );

      const findData = await findResponse.json();
      
      if (!findResponse.ok || !findData.success) {
        return new Response(JSON.stringify({
          success: false,
          error: 'Failed to find DNS record',
          details: findData.errors || findResponse.statusText
        }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      if (findData.result.length === 0) {
        return new Response(JSON.stringify({
          success: false,
          error: `DNS record not found: ${recordName}`
        }), {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      targetRecordId = findData.result[0].id;
    }

    if (!targetRecordId) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Either Record ID or Record Name is required'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Get current record details
    const getResponse = await fetch(
      `https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records/${targetRecordId}`,
      {
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json'
        }
      }
    );

    const getData = await getResponse.json();

    if (!getResponse.ok || !getData.success) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Failed to fetch DNS record',
        details: getData.errors || getResponse.statusText
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const currentRecord = getData.result;

    if (!currentRecord.proxiable) {
      return new Response(JSON.stringify({
        success: false,
        error: `This record type (${currentRecord.type}) cannot be proxied. Only A, AAAA, and CNAME records can use Cloudflare proxy.`,
        record: {
          name: currentRecord.name,
          type: currentRecord.type
        }
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Determine new proxy status
    let newProxiedStatus;
    if (action === 'toggle') {
      newProxiedStatus = !currentRecord.proxied;
    } else if (action === 'set') {
      if (typeof proxied !== 'boolean') {
        return new Response(JSON.stringify({
          success: false,
          error: 'proxied must be true or false when action is "set"'
        }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      newProxiedStatus = proxied;
    } else {
      return new Response(JSON.stringify({
        success: false,
        error: 'action must be either "toggle" or "set"'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Update the record
    const updateResponse = await fetch(
      `https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records/${targetRecordId}`,
      {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          proxied: newProxiedStatus
        })
      }
    );

    const updateData = await updateResponse.json();

    if (!updateResponse.ok || !updateData.success) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Failed to update DNS record',
        details: updateData.errors || updateResponse.statusText
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({
      success: true,
      message: `Proxy mode ${action === 'toggle' ? 'toggled' : 'updated'} successfully`,
      record: {
        id: updateData.result.id,
        name: updateData.result.name,
        type: updateData.result.type,
        content: updateData.result.content,
        proxied: updateData.result.proxied,
        previousStatus: currentRecord.proxied
      }
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
}

/**
 * Handle listing DNS records with custom credentials
 */
async function handleListDNSRecords(request, corsHeaders) {
  try {
    const body = await request.json();
    const { apiToken, zoneId } = body;

    if (!apiToken || !zoneId) {
      return new Response(JSON.stringify({
        success: false,
        error: 'API Token and Zone ID are required'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const response = await fetch(
      `https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records`,
      {
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json'
        }
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Failed to fetch DNS records',
        details: data.errors || response.statusText
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const records = data.result.map(record => ({
      id: record.id,
      name: record.name,
      type: record.type,
      content: record.content,
      proxied: record.proxied,
      ttl: record.ttl,
      proxiable: record.proxiable
    }));

    return new Response(JSON.stringify({
      success: true,
      count: records.length,
      records: records
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
}

// Legacy functions for backward compatibility
async function handleListRecords(env, corsHeaders) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}/dns_records`,
    {
      headers: {
        'Authorization': `Bearer ${env.CF_API_TOKEN}`,
        'Content-Type': 'application/json'
      }
    }
  );

  const data = await response.json();

  if (!data.success) {
    return new Response(JSON.stringify({
      success: false,
      error: 'Failed to fetch DNS records',
      details: data.errors
    }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const records = data.result.map(record => ({
    id: record.id,
    name: record.name,
    type: record.type,
    content: record.content,
    proxied: record.proxied,
    ttl: record.ttl,
    proxiable: record.proxiable
  }));

  return new Response(JSON.stringify({
    success: true,
    count: records.length,
    records: records
  }), {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

async function handleToggleProxy(request, env, corsHeaders) {
  const body = await request.json();
  const { recordId, name } = body;

  if (!recordId && !name) {
    return new Response(JSON.stringify({
      success: false,
      error: 'Either recordId or name is required'
    }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  let targetRecordId = recordId;

  if (!targetRecordId && name) {
    const findResponse = await fetch(
      `https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}/dns_records?name=${encodeURIComponent(name)}`,
      {
        headers: {
          'Authorization': `Bearer ${env.CF_API_TOKEN}`,
          'Content-Type': 'application/json'
        }
      }
    );

    const findData = await findResponse.json();
    if (findData.success && findData.result.length > 0) {
      targetRecordId = findData.result[0].id;
    } else {
      return new Response(JSON.stringify({
        success: false,
        error: `DNS record not found: ${name}`
      }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
  }

  const getResponse = await fetch(
    `https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}/dns_records/${targetRecordId}`,
    {
      headers: {
        'Authorization': `Bearer ${env.CF_API_TOKEN}`,
        'Content-Type': 'application/json'
      }
    }
  );

  const getData = await getResponse.json();

  if (!getData.success) {
    return new Response(JSON.stringify({
      success: false,
      error: 'Failed to fetch DNS record',
      details: getData.errors
    }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const currentRecord = getData.result;
  
  if (!currentRecord.proxiable) {
    return new Response(JSON.stringify({
      success: false,
      error: 'This record type cannot be proxied',
      record: {
        name: currentRecord.name,
        type: currentRecord.type
      }
    }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const newProxiedStatus = !currentRecord.proxied;

  const updateResponse = await fetch(
    `https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}/dns_records/${targetRecordId}`,
    {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${env.CF_API_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        proxied: newProxiedStatus
      })
    }
  );

  const updateData = await updateResponse.json();

  if (!updateData.success) {
    return new Response(JSON.stringify({
      success: false,
      error: 'Failed to update DNS record',
      details: updateData.errors
    }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  return new Response(JSON.stringify({
    success: true,
    message: 'Proxy mode toggled successfully',
    record: {
      id: updateData.result.id,
      name: updateData.result.name,
      type: updateData.result.type,
      content: updateData.result.content,
      proxied: updateData.result.proxied,
      previousStatus: currentRecord.proxied
    }
  }), {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

async function handleSetProxy(request, env, corsHeaders) {
  const body = await request.json();
  const { recordId, name, proxied } = body;

  if (typeof proxied !== 'boolean') {
    return new Response(JSON.stringify({
      success: false,
      error: 'proxied must be a boolean (true/false)'
    }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  if (!recordId && !name) {
    return new Response(JSON.stringify({
      success: false,
      error: 'Either recordId or name is required'
    }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  let targetRecordId = recordId;

  if (!targetRecordId && name) {
    const findResponse = await fetch(
      `https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}/dns_records?name=${encodeURIComponent(name)}`,
      {
        headers: {
          'Authorization': `Bearer ${env.CF_API_TOKEN}`,
          'Content-Type': 'application/json'
        }
      }
    );

    const findData = await findResponse.json();
    if (findData.success && findData.result.length > 0) {
      targetRecordId = findData.result[0].id;
    } else {
      return new Response(JSON.stringify({
        success: false,
        error: `DNS record not found: ${name}`
      }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
  }

  const updateResponse = await fetch(
    `https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}/dns_records/${targetRecordId}`,
    {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${env.CF_API_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        proxied: proxied
      })
    }
  );

  const updateData = await updateResponse.json();

  if (!updateData.success) {
    return new Response(JSON.stringify({
      success: false,
      error: 'Failed to update DNS record',
      details: updateData.errors
    }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  return new Response(JSON.stringify({
    success: true,
    message: `Proxy mode set to ${proxied ? 'enabled' : 'disabled'}`,
    record: {
      id: updateData.result.id,
      name: updateData.result.name,
      type: updateData.result.type,
      content: updateData.result.content,
      proxied: updateData.result.proxied
    }
  }), {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

/**
 * Generate Web UI HTML
 */
function getWebUI() {
  return `<!DOCTYPE html>
<html lang="th">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Cloudflare DNS Proxy Manager</title>
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }
        
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 20px;
        }
        
        .container {
            background: white;
            border-radius: 20px;
            box-shadow: 0 20px 60px rgba(0,0,0,0.3);
            max-width: 600px;
            width: 100%;
            padding: 40px;
        }
        
        h1 {
            color: #333;
            margin-bottom: 10px;
            font-size: 28px;
            text-align: center;
        }
        
        .subtitle {
            text-align: center;
            color: #666;
            margin-bottom: 30px;
            font-size: 14px;
        }
        
        .form-group {
            margin-bottom: 20px;
        }
        
        label {
            display: block;
            margin-bottom: 8px;
            color: #333;
            font-weight: 600;
            font-size: 14px;
        }
        
        input[type="text"],
        input[type="password"],
        select {
            width: 100%;
            padding: 12px 15px;
            border: 2px solid #e1e8ed;
            border-radius: 10px;
            font-size: 14px;
            transition: all 0.3s;
            font-family: inherit;
        }
        
        input[type="text"]:focus,
        input[type="password"]:focus,
        select:focus {
            outline: none;
            border-color: #667eea;
            box-shadow: 0 0 0 3px rgba(102, 126, 234, 0.1);
        }
        
        .input-hint {
            font-size: 12px;
            color: #666;
            margin-top: 5px;
        }
        
        .radio-group {
            display: flex;
            gap: 20px;
            margin-top: 10px;
        }
        
        .radio-option {
            flex: 1;
        }
        
        .radio-option input[type="radio"] {
            display: none;
        }
        
        .radio-option label {
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 12px;
            border: 2px solid #e1e8ed;
            border-radius: 10px;
            cursor: pointer;
            transition: all 0.3s;
            font-weight: 500;
        }
        
        .radio-option input[type="radio"]:checked + label {
            background: #667eea;
            border-color: #667eea;
            color: white;
        }
        
        .action-group {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 15px;
            margin-top: 10px;
        }
        
        .action-btn {
            padding: 12px;
            border: 2px solid #e1e8ed;
            border-radius: 10px;
            background: white;
            cursor: pointer;
            transition: all 0.3s;
            font-weight: 600;
            font-size: 14px;
        }
        
        .action-btn.active {
            background: #667eea;
            border-color: #667eea;
            color: white;
        }
        
        .action-btn:hover {
            border-color: #667eea;
        }
        
        .btn-primary {
            width: 100%;
            padding: 15px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: white;
            border: none;
            border-radius: 10px;
            font-size: 16px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.3s;
            margin-top: 10px;
        }
        
        .btn-primary:hover {
            transform: translateY(-2px);
            box-shadow: 0 10px 20px rgba(102, 126, 234, 0.3);
        }
        
        .btn-primary:active {
            transform: translateY(0);
        }
        
        .btn-primary:disabled {
            opacity: 0.6;
            cursor: not-allowed;
            transform: none;
        }
        
        .btn-secondary {
            width: 100%;
            padding: 12px;
            background: white;
            color: #667eea;
            border: 2px solid #667eea;
            border-radius: 10px;
            font-size: 14px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.3s;
            margin-top: 10px;
        }
        
        .btn-secondary:hover {
            background: #f8f9fa;
        }
        
        .alert {
            padding: 15px;
            border-radius: 10px;
            margin-top: 20px;
            font-size: 14px;
            animation: slideIn 0.3s;
        }
        
        @keyframes slideIn {
            from {
                opacity: 0;
                transform: translateY(-10px);
            }
            to {
                opacity: 1;
                transform: translateY(0);
            }
        }
        
        .alert-success {
            background: #d4edda;
            color: #155724;
            border: 1px solid #c3e6cb;
        }
        
        .alert-error {
            background: #f8d7da;
            color: #721c24;
            border: 1px solid #f5c6cb;
        }
        
        .alert-info {
            background: #d1ecf1;
            color: #0c5460;
            border: 1px solid #bee5eb;
        }
        
        .record-info {
            background: #f8f9fa;
            padding: 15px;
            border-radius: 10px;
            margin-top: 15px;
            font-size: 13px;
        }
        
        .record-info-row {
            display: flex;
            justify-content: space-between;
            padding: 8px 0;
            border-bottom: 1px solid #e1e8ed;
        }
        
        .record-info-row:last-child {
            border-bottom: none;
        }
        
        .record-info-label {
            font-weight: 600;
            color: #666;
        }
        
        .record-info-value {
            color: #333;
        }
        
        .status-badge {
            display: inline-block;
            padding: 4px 12px;
            border-radius: 20px;
            font-size: 12px;
            font-weight: 600;
        }
        
        .status-badge.enabled {
            background: #d4edda;
            color: #155724;
        }
        
        .status-badge.disabled {
            background: #f8d7da;
            color: #721c24;
        }
        
        .loading {
            display: inline-block;
            width: 14px;
            height: 14px;
            border: 2px solid #ffffff;
            border-radius: 50%;
            border-top-color: transparent;
            animation: spin 0.8s linear infinite;
            margin-left: 10px;
        }
        
        @keyframes spin {
            to { transform: rotate(360deg); }
        }
        
        .records-list {
            max-height: 300px;
            overflow-y: auto;
            margin-top: 15px;
            border: 1px solid #e1e8ed;
            border-radius: 10px;
        }
        
        .record-item {
            padding: 12px 15px;
            border-bottom: 1px solid #e1e8ed;
            cursor: pointer;
            transition: all 0.2s;
        }
        
        .record-item:last-child {
            border-bottom: none;
        }
        
        .record-item:hover {
            background: #f8f9fa;
        }
        
        .record-item.selected {
            background: #e7f0ff;
            border-left: 3px solid #667eea;
        }
        
        .record-name {
            font-weight: 600;
            color: #333;
            margin-bottom: 4px;
        }
        
        .record-details {
            font-size: 12px;
            color: #666;
        }
        
        .hidden {
            display: none;
        }
    </style>
</head>
<body>
    <div class="container">
        <h1>🔧 DNS Proxy Manager</h1>
        
        <form id="dnsForm">
            <div class="form-group">
                <label for="apiToken">API Token</label>
                <input type="password" id="apiToken" required placeholder="กรอก Cloudflare API Token">
                <div class="input-hint">Cloudflare Dashboard → Profile → API Tokens</div>
            </div>
            
            <div class="form-group">
                <label for="zoneId">Zone ID</label>
                <input type="text" id="zoneId" required placeholder="กรอก Zone ID">
                <div class="input-hint">Cloudflare Dashboard → Overview</div>
            </div>
            
            <button type="button" class="btn-secondary" id="loadRecordsBtn">
                📋 โหลด DNS Records
            </button>
            
            <div id="recordsSection" class="hidden">
                <div class="form-group">
                    <label>เลือก DNS Record</label>
                    <div class="records-list" id="recordsList"></div>
                </div>
            </div>
            
            <div class="form-group">
                <label for="recordName">หรือกรอก Domain Name</label>
                <input type="text" id="recordName" placeholder="เช่น example.com หรือ www.example.com">
                <div class="input-hint">ใช้ได้เฉพาะเมื่อไม่ได้เลือกจากรายการข้างบน</div>
            </div>
            
            <div class="form-group">
                <label>การกระทำ</label>
                <div class="action-group">
                    <button type="button" class="action-btn active" data-action="toggle">
                        🔄 Toggle (สลับ)
                    </button>
                    <button type="button" class="action-btn" data-action="set">
                        ⚙️ Set (กำหนด)
                    </button>
                </div>
            </div>
            
            <div class="form-group hidden" id="proxyStatusGroup">
                <label>Proxy Status</label>
                <div class="radio-group">
                    <div class="radio-option">
                        <input type="radio" id="proxyOn" name="proxied" value="true" checked>
                        <label for="proxyOn">🟢 เปิด Proxy</label>
                    </div>
                    <div class="radio-option">
                        <input type="radio" id="proxyOff" name="proxied" value="false">
                        <label for="proxyOff">🔴 ปิด Proxy</label>
                    </div>
                </div>
            </div>
            
            <button type="submit" class="btn-primary" id="submitBtn">
                ดำเนินการ
            </button>
        </form>
        
        <div id="result"></div>
    </div>

    <script>
        let selectedAction = 'toggle';
        let selectedRecordId = null;
        
        // Handle action buttons
        document.querySelectorAll('.action-btn').forEach(btn => {
            btn.addEventListener('click', function() {
                document.querySelectorAll('.action-btn').forEach(b => b.classList.remove('active'));
                this.classList.add('active');
                selectedAction = this.dataset.action;
                
                const proxyStatusGroup = document.getElementById('proxyStatusGroup');
                if (selectedAction === 'set') {
                    proxyStatusGroup.classList.remove('hidden');
                } else {
                    proxyStatusGroup.classList.add('hidden');
                }
            });
        });
        
        // Load DNS records
        document.getElementById('loadRecordsBtn').addEventListener('click', async function() {
            const apiToken = document.getElementById('apiToken').value;
            const zoneId = document.getElementById('zoneId').value;
            
            if (!apiToken || !zoneId) {
                showResult('error', 'กรุณากรอก API Token และ Zone ID');
                return;
            }
            
            const btn = this;
            btn.disabled = true;
            btn.innerHTML = '⏳ กำลังโหลด...';
            
            try {
                const response = await fetch('/api/dns/list', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ apiToken, zoneId })
                });
                
                const data = await response.json();
                
                if (data.success) {
                    displayRecords(data.records);
                    document.getElementById('recordsSection').classList.remove('hidden');
                    showResult('success', \`โหลดสำเร็จ! พบ \${data.count} records\`);
                } else {
                    showResult('error', data.error || 'เกิดข้อผิดพลาด');
                }
            } catch (error) {
                showResult('error', 'ไม่สามารถเชื่อมต่อได้: ' + error.message);
            } finally {
                btn.disabled = false;
                btn.innerHTML = '📋 โหลด DNS Records';
            }
        });
        
        // Display records list
        function displayRecords(records) {
            const list = document.getElementById('recordsList');
            list.innerHTML = '';
            
            records.forEach(record => {
                const item = document.createElement('div');
                item.className = 'record-item';
                item.dataset.recordId = record.id;
                
                const proxiedBadge = record.proxied 
                    ? '<span class="status-badge enabled">Proxied</span>'
                    : '<span class="status-badge disabled">DNS Only</span>';
                
                item.innerHTML = \`
                    <div class="record-name">\${record.name} \${proxiedBadge}</div>
                    <div class="record-details">\${record.type} → \${record.content}</div>
                \`;
                
                item.addEventListener('click', function() {
                    document.querySelectorAll('.record-item').forEach(i => i.classList.remove('selected'));
                    this.classList.add('selected');
                    selectedRecordId = this.dataset.recordId;
                    document.getElementById('recordName').value = '';
                });
                
                list.appendChild(item);
            });
        }
        
        // Handle form submission
        document.getElementById('dnsForm').addEventListener('submit', async function(e) {
            e.preventDefault();
            
            const apiToken = document.getElementById('apiToken').value;
            const zoneId = document.getElementById('zoneId').value;
            const recordName = document.getElementById('recordName').value;
            
            if (!apiToken || !zoneId) {
                showResult('error', 'กรุณากรอก API Token และ Zone ID');
                return;
            }
            
            if (!selectedRecordId && !recordName) {
                showResult('error', 'กรุณาเลือก DNS Record หรือกรอก Domain Name');
                return;
            }
            
            const submitBtn = document.getElementById('submitBtn');
            submitBtn.disabled = true;
            submitBtn.innerHTML = 'กำลังดำเนินการ... <span class="loading"></span>';
            
            const requestBody = {
                apiToken,
                zoneId,
                action: selectedAction
            };
            
            if (selectedRecordId) {
                requestBody.recordId = selectedRecordId;
            } else {
                requestBody.recordName = recordName;
            }
            
            if (selectedAction === 'set') {
                requestBody.proxied = document.querySelector('input[name="proxied"]:checked').value === 'true';
            }
            
            try {
                const response = await fetch('/api/dns/manage', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(requestBody)
                });
                
                const data = await response.json();
                
                if (data.success) {
                    showResult('success', data.message, data.record);
                    // Refresh records list if visible
                    if (!document.getElementById('recordsSection').classList.contains('hidden')) {
                        document.getElementById('loadRecordsBtn').click();
                    }
                } else {
                    showResult('error', data.error || 'เกิดข้อผิดพลาด');
                }
            } catch (error) {
                showResult('error', 'ไม่สามารถเชื่อมต่อได้: ' + error.message);
            } finally {
                submitBtn.disabled = false;
                submitBtn.innerHTML = 'ดำเนินการ';
            }
        });
        
        // Show result message
        function showResult(type, message, record = null) {
            const resultDiv = document.getElementById('result');
            
            let html = \`<div class="alert alert-\${type}">\${message}</div>\`;
            
            if (record) {
                const statusBadge = record.proxied 
                    ? '<span class="status-badge enabled">Proxied ON</span>'
                    : '<span class="status-badge disabled">Proxied OFF</span>';
                
                html += \`
                    <div class="record-info">
                        <div class="record-info-row">
                            <span class="record-info-label">ชื่อ:</span>
                            <span class="record-info-value">\${record.name}</span>
                        </div>
                        <div class="record-info-row">
                            <span class="record-info-label">ประเภท:</span>
                            <span class="record-info-value">\${record.type}</span>
                        </div>
                        <div class="record-info-row">
                            <span class="record-info-label">ชี้ไปที่:</span>
                            <span class="record-info-value">\${record.content}</span>
                        </div>
                        <div class="record-info-row">
                            <span class="record-info-label">สถานะ:</span>
                            <span class="record-info-value">\${statusBadge}</span>
                        </div>
                        \${record.previousStatus !== undefined ? \`
                        <div class="record-info-row">
                            <span class="record-info-label">สถานะก่อนหน้า:</span>
                            <span class="record-info-value">\${record.previousStatus ? 'Proxied ON' : 'Proxied OFF'}</span>
                        </div>
                        \` : ''}
                    </div>
                \`;
            }
            
            resultDiv.innerHTML = html;
            
            // Auto-hide success messages after 5 seconds
            if (type === 'success') {
                setTimeout(() => {
                    resultDiv.innerHTML = '';
                }, 5000);
            }
        }
    </script>
</body>
</html>`;
}
