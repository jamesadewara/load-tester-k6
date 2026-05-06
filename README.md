# SOLID k6 Backend API Load Test

A comprehensive load testing suite for backend API scalability, performance, reliability, and error rate analysis.

## Overview

This project tests the backend API through multiple stages:
- **Warm-up**: Gradual traffic ramp-up
- **50 Users**: Standard load testing
- **100 Users**: Increased load
- **Spike**: Peak traffic simulation
- **Cool-down**: Gradual wind-down

## Prerequisites

- k6 installed ([Installation Guide](https://k6.io/docs/getting-started/installation/))
- k6 v0.43+ (for web dashboard feature)

## Getting Started

### Basic Run

```bash
k6 run load-test.js
```

### Run with HTML Report

```bash
k6 run --out web-dashboard load-test.js
```

### Run Against Different Base URL

```bash
k6 run -e BASE_URL=https://your-api.com load-test.js
```

### Run Specific Scenario Only

```bash
k6 run --env SCENARIO=stress load-test.js
```

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `BASE_URL` | Target API base URL | `http://localhost` |
| `SCENARIO` | Specific scenario to run | `all` |

## License

See [LICENSE](./LICENSE) for details.
 